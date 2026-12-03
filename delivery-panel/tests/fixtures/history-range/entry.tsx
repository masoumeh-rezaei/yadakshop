import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { HistoryTimeline } from '../../../src/components/HistoryTimeline';
import '../../../src/styles.css';

const observations = { previews: [] as number[][], commits: [] as number[][] };
(window as any).observations = observations;
function Fixture() {
  const [range, setRange] = useState<[number, number]>([600, 840]);
  const [day, setDay] = useState<string | null>('2026-12-03');
  const [loading, setLoading] = useState(false);
  useEffect(() => {
    (window as any).fixture = {
      range: (range: [number, number]) => { observations.previews = []; observations.commits = []; setRange(range); },
      day: (value: string | null) => { setDay(value); setRange([0, 1440]); },
      loading: setLoading,
    };
  }, []);
  return <HistoryTimeline driverName="پیک آزمایشی" days={[{ date: '2026-12-03' }, { date: '2026-12-02' }]} selectedDay={day}
    range={range} rangeActive loading={false} dayLoading={loading} error="" dayError="" pointCount={10}
    onSelectDay={value => { setDay(value); setRange([0, 1440]); }}
    onRangeChange={value => { observations.previews.push(value); setRange(value); }}
    onRangeCommit={value => { observations.commits.push(value); }} onReset={() => setDay(null)} onRetry={() => {}} onClose={() => setDay(null)} />;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
