import { afterEach, expect, it } from 'vitest';
import { refuseRealData } from '../config/stage.ts';

afterEach(() => { delete process.env.STAGE_A_ALLOW_REAL_DATA; });

it('refuses a real address by default and lets it through only when the host sets the switch', () => {
  expect(() => refuseRealData('From: someone@gmail.com')).toThrow(/synthetic/);
  process.env.STAGE_A_ALLOW_REAL_DATA = '1';
  expect(() => refuseRealData('From: someone@gmail.com')).not.toThrow();
  process.env.STAGE_A_ALLOW_REAL_DATA = '0';
  expect(() => refuseRealData('From: someone@gmail.com')).toThrow(/synthetic/);
});
