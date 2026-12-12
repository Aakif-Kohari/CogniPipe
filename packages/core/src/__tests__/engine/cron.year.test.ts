import { nextCronRun, parseCron } from '../../engine/cron';

describe('nextCronRun — years below 100', () => {
  const everyMinute = parseCron('* * * * *');

  it('returns undefined for a year-50 `after` instead of silently searching 1950', () => {
    expect(nextCronRun(everyMinute, new Date('0050-01-01T00:00:00Z'))).toBeUndefined();
  });

  it('returns undefined for a negative year', () => {
    expect(nextCronRun(everyMinute, new Date('-000001-01-01T00:00:00Z'))).toBeUndefined();
  });

  it('still works for year 100 and later', () => {
    expect(nextCronRun(everyMinute, new Date('0100-01-01T00:00:00Z'))?.getUTCFullYear()).toBe(100);
  });
});
