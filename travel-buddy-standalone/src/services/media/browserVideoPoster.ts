/** Capture a JPEG from a browser picker URL. Release the decoder on every exit. */
export function browserVideoPoster(uri: string, timeMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.preload = 'auto';
    video.muted = true;
    video.playsInline = true;
    const timer = setTimeout(() => finish(null), 5000);

    function finish(result: string | null) {
      clearTimeout(timer);
      video.onloadeddata = video.onseeked = video.onerror = null;
      video.removeAttribute('src');
      video.load();
      resolve(result);
    }

    function capture() {
      try {
        const { videoWidth, videoHeight } = video;
        if (!videoWidth || !videoHeight) return finish(null);
        const scale = Math.min(1, 640 / Math.max(videoWidth, videoHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(videoWidth * scale));
        canvas.height = Math.max(1, Math.round(videoHeight * scale));
        const context = canvas.getContext('2d');
        if (!context) return finish(null);
        context.drawImage(video, 0, 0, canvas.width, canvas.height);
        finish(canvas.toDataURL('image/jpeg', 0.8));
      } catch {
        finish(null);
      }
    }

    video.onloadeddata = () => {
      video.onloadeddata = null;
      // Browser-recorded WebM can have no duration or seek index. The first decoded frame is usable.
      if (!Number.isFinite(video.duration) || video.duration <= 0) return capture();
      const target = Math.min(timeMs / 1000, video.duration / 2);
      if (target <= video.currentTime) return capture();
      video.onseeked = capture;
      try {
        video.currentTime = target;
      } catch {
        capture();
      }
    };
    video.onerror = () => finish(null);
    video.src = uri;
  });
}
