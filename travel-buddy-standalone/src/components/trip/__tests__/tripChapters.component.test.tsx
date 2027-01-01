/**
 * Which chapters a trip's page opens with, and what the boarding pass counts.
 */
import React from 'react';
import { Text } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import { chapterOrder, InOrder, inTurn, tripStage, useChapters, type ChapterKey } from '../tripChapters.tsx';
import { TripHero } from '../TripFront.tsx';

// NOTE: stub: the sheet belongs to the button and has its own tests.
jest.mock('../../AddToPlanSheet', () => ({ AddToPlanSheet: () => null }));

describe('tripStage', () => {
  it.each([
    ['upcoming', '2026-12-31', 'during'], // its first day has come, and nobody has written the status since
    ['planning', '2026-12-01', 'during'],
    ['upcoming', '2027-01-01', 'before'],
    ['active', null, 'during'],
    ['planning', null, 'before'],
    ['draft', '2026-12-01', 'before'],
    ['completed', '2026-12-01', 'after'],
    ['cancelled', '2027-03-01', 'after'],
    ['archived', '2027-03-01', 'after'],
  ])('%s, starting %s, is %s', (status, start, stage) => {
    expect(tripStage(status, start, '2026-12-31')).toBe(stage);
  });
});

describe('the boarding pass', () => {
  const trip = (status: string) => ({
    id: 't', title: 'Tokyo after dark', destinationCity: 'Tokyo', destinationCountry: 'Japan', neighborhoods: [], startDate: '2027-01-10', endDate: '2027-01-17', nights: 7,
    status, visibility: 'private', travelStyle: '', openToMeet: false, coverUrl: '', progress: 0, progressSteps: [], timeline: [], savedIdeas: [], safetyStatus: 'unknown', tripNotes: null,
  }) as any;

  it('counts the days to a trip that lies ahead', async () => {
    await render(<TripHero trip={trip('upcoming')} timezone="Asia/Tokyo" shownStatus="upcoming" todayDate="2026-12-31" />);
    expect(screen.getByText('10 days to go')).toBeTruthy();
  });

  it('does not count the days to a trip that was called off', async () => {
    await render(<TripHero trip={trip('cancelled')} timezone="Asia/Tokyo" shownStatus="cancelled" todayDate="2026-12-31" past />);
    expect(screen.queryByText(/to go/)).toBeNull();
    expect(screen.getByText('7 nights')).toBeTruthy();
  });
});

describe('a trip that needs attention', () => {
  it.each(['before', 'during', 'after'] as const)('opens with the chapter of the call for help, %s the trip, and loses no other', (stage) => {
    const calm = chapterOrder(stage), urgent = chapterOrder(stage, true);
    expect(urgent[0]).toBe('today');
    expect(urgent.slice(1)).toEqual(calm.filter((key) => key !== 'today'));
  });

  it('moves the card that asked the server, and does not build it a second time', async () => {
    const built = jest.fn();
    const Moment = () => { React.useEffect(() => { built(); }, []); return <Text>Safety first</Text>; };
    const Page = ({ urgent }: { urgent: boolean }) => {
      const chapters = useChapters('after', urgent);
      const plain = (key: ChapterKey) => ({ heading: null, body: <Text>{key}</Text> });
      return (
        <InOrder chapters={chapters} parts={{
          ready: plain('ready'), plan: plain('plan'), place: plain('place'), crew: plain('crew'), money: plain('money'), memories: plain('memories'), manage: plain('manage'),
          today: { heading: null, body: <>{inTurn(urgent, <Moment key="moment" />, <Text key="brief">brief</Text>)}</> },
        }} />
      );
    };
    const words = () => screen.getAllByText(/./).map((one) => one.props.children);
    const page = await render(<Page urgent={false} />);
    expect(words().slice(0, 2)).toEqual(['memories', 'money']);
    expect(words().indexOf('Safety first')).toBeGreaterThan(words().indexOf('brief'));
    await page.rerender(<Page urgent />);
    expect(words().slice(0, 3)).toEqual(['Safety first', 'brief', 'memories']);
    expect(built).toHaveBeenCalledTimes(1);
  });
});
