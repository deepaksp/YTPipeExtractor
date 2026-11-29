/**
 * Unit tests for src/cookie.js.  Run: npm test
 */
import assert from 'node:assert/strict';
import { parseCookieInput, cookieNames } from '../src/cookie.js';

const cases = [
  {
    name: 'header string',
    input: 'SID=a; HSID=b; SSID=c',
    expect: 'SID=a; HSID=b; SSID=c',
  },
  {
    name: 'curl cookie prefix',
    input: 'cookie: SID=a; HSID=b',
    expect: 'SID=a; HSID=b',
  },
  {
    name: 'multi-line header',
    input: 'SID=a;\nHSID=b',
    expect: 'SID=a; HSID=b',
  },
  {
    name: 'browser JSON array',
    input: JSON.stringify([
      { name: 'SID', value: 'a' },
      { name: 'HSID', value: 'b' },
    ]),
    expect: 'SID=a; HSID=b',
  },
  {
    name: 'browser JSON object',
    input: JSON.stringify({ cookies: [{ name: 'SID', value: 'a' }] }),
    expect: 'SID=a',
  },
  {
    name: 'netscape cookies.txt',
    input: [
      '# Netscape HTTP Cookie File',
      '#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1800000000\tSID\ta',
      '.youtube.com\tTRUE\t/\tFALSE\t1800000000\tHSID\tb',
    ].join('\n'),
    expect: 'SID=a; HSID=b',
  },
];

let failed = 0;
for (const { name, input, expect } of cases) {
  try {
    assert.equal(parseCookieInput(input), expect);
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name}\n      got: ${JSON.stringify(parseCookieInput(input))}\n      want: ${JSON.stringify(expect)}`);
  }
}

assert.deepEqual(cookieNames('SID=a; HSID=b'), ['SID', 'HSID']);
console.log('PASS  cookieNames');

if (parseCookieInput('') !== undefined) {
  failed++;
  console.log('FAIL  empty input');
} else {
  console.log('PASS  empty input');
}

console.log(failed ? `\n${failed} failed` : '\nAll cookie tests passed');
process.exit(failed ? 1 : 0);
