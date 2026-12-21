/**
 * livekitBridge — onActiveSpeakers maps LiveKit ActiveSpeakersChanged
 * participants to user ids (identity === userId per server token minting).
 */

const mockConnect = jest.fn(async () => {});
const mockRooms: { localParticipant: { setMicrophoneEnabled: jest.Mock; setCameraEnabled: jest.Mock }; disconnect: jest.Mock }[] = [];
const roomHandlers: Record<string, (arg: any) => void> = {};

// NOTE: no jest.requireActual spread — @livekit/react-native needs the native
// WebRTC module, which is absent under jest-expo; requiring the actual module
// would throw. The bridge only touches registerGlobals + AudioSession, mocked
// fully here.
jest.mock('@livekit/react-native', () => ({
  registerGlobals: jest.fn(),
  AudioSession: {
    startAudioSession: jest.fn(async () => {}),
    stopAudioSession: jest.fn(async () => {}),
    configureAudio: jest.fn(async () => {}),
  },
  AndroidAudioTypePresets: { media: {}, communication: {} },
}));

// NOTE: no jest.requireActual spread — livekit-client is a transitive native
// dep resolved only at runtime (mocked as virtual); the real module depends on
// browser/WebRTC globals unavailable in jest. The bridge uses only Room,
// RoomEvent, and ConnectionState, all provided below.
jest.mock('livekit-client', () => ({
  Room: class {
    localParticipant = {
      setMicrophoneEnabled: jest.fn(async () => {}),
      setCameraEnabled: jest.fn(async () => {}),
    };
    on(event: string, cb: (arg: any) => void) { roomHandlers[event] = cb; }
    constructor() { mockRooms.push(this); }
    connect = mockConnect;
    disconnect = jest.fn(async () => {});
  },
  RoomEvent: {
    ConnectionStateChanged: 'connectionStateChanged',
    ActiveSpeakersChanged: 'activeSpeakersChanged',
  },
  ConnectionState: { Connected: 'connected', Reconnecting: 'reconnecting', Disconnected: 'disconnected' },
}), { virtual: true });

import { createLiveKitBridge } from '../livekitBridge.ts';

beforeEach(() => { mockRooms.length = 0; });

describe('livekitBridge room transitions', () => {
  const connection = { url: 'wss://x', token: 't', videoEnabled: false };

  it('never requests the microphone on a subscribe-only connection', async () => {
    const bridge = createLiveKitBridge()!;
    await bridge.connect({ ...connection, microphoneEnabled: false });
    expect(mockRooms[0].localParticipant.setMicrophoneEnabled).not.toHaveBeenCalledWith(true);
  });

  it('isolates delayed media and callbacks from a replacement room', async () => {
    let release!: () => void;
    mockConnect.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    const bridge = createLiveKitBridge()!;
    const first = bridge.connect({ ...connection, videoEnabled: true });
    const stale = { ...roomHandlers };
    await bridge.disconnect();
    const connectionChanged = jest.fn();
    const speaking = jest.fn();
    bridge.onConnectionState!(connectionChanged);
    bridge.onActiveSpeakers!(speaking);
    await bridge.connect(connection);
    release();
    await first;
    stale.connectionStateChanged('disconnected');
    stale.activeSpeakersChanged([{ identity: 'private' }]);
    expect(connectionChanged).not.toHaveBeenCalled();
    expect(speaking).not.toHaveBeenCalled();
    expect(mockRooms[0].localParticipant.setMicrophoneEnabled).not.toHaveBeenCalled();
    expect(mockRooms[1].localParticipant.setMicrophoneEnabled).toHaveBeenCalledTimes(1);
    expect(mockRooms[1].localParticipant.setCameraEnabled).not.toHaveBeenCalled();
    roomHandlers.connectionStateChanged('connected');
    expect(connectionChanged).toHaveBeenCalledWith('connected');
  });

  it('cancels a role reconnect if the user leaves during the previous disconnect', async () => {
    const bridge = createLiveKitBridge()!;
    await bridge.connect(connection);
    let release!: () => void;
    mockRooms[0].disconnect.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    const reconnect = bridge.connect(connection);
    await bridge.disconnect();
    release();
    await reconnect;
    expect(mockRooms).toHaveLength(1);
  });
});

describe('livekitBridge onActiveSpeakers', () => {
  it('emits speaker identities as user ids and clears when speakers stop', async () => {
    const bridge = createLiveKitBridge();
    expect(bridge).not.toBeNull();
    const seen: string[][] = [];
    const unbind = bridge!.onActiveSpeakers!((ids) => seen.push(ids));

    await bridge!.connect({ url: 'wss://x', token: 't', videoEnabled: false });
    const fire = roomHandlers['activeSpeakersChanged'];
    expect(typeof fire).toBe('function');

    fire([{ identity: 'user-a' }, { identity: 'user-b' }]);
    expect(seen[seen.length - 1]).toEqual(['user-a', 'user-b']);

    // Non-string / empty identities are dropped, not passed through.
    fire([{ identity: '' }, { identity: null }, { identity: 'user-c' }]);
    expect(seen[seen.length - 1]).toEqual(['user-c']);

    // Everyone stopped speaking → empty list clears the indicator.
    fire([]);
    expect(seen[seen.length - 1]).toEqual([]);

    // Unbound listeners no longer receive events.
    unbind();
    const count = seen.length;
    fire([{ identity: 'user-d' }]);
    expect(seen.length).toBe(count);
  });

  it('drops speaker listeners on disconnect', async () => {
    const bridge = createLiveKitBridge();
    const seen: string[][] = [];
    bridge!.onActiveSpeakers!((ids) => seen.push(ids));
    await bridge!.connect({ url: 'wss://x', token: 't', videoEnabled: false });
    const fire = roomHandlers['activeSpeakersChanged'];
    await bridge!.disconnect();
    fire([{ identity: 'user-a' }]);
    expect(seen).toEqual([]);
  });
});
