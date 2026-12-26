import * as chai from 'chai';
import { JestChaiExpect } from '@vitest/expect';
chai.use(JestChaiExpect);
export const expect = chai.expect;
expect.poll = (read) =>
  new Proxy(
    {},
    {
      get:
        (_, matcher) =>
        async (...args) => {
          const start = performance.now();
          for (;;) {
            try {
              expect(read())[matcher](...args);
              return;
            } catch (e) {
              if (performance.now() - start > 5000) {
                throw new Error(
                  'poll ' + String(read).slice(0, 65) + ' ' + e.message
                );
              }
            }
            await new Promise((r) => setTimeout(r, 50));
          }
        },
    }
  );
export const tests = [];
export const describe = (_, setup) => setup();
export function test(name, fn) {
  tests.push({ name, fn });
}
test.each = (cases) => (name, fn) =>
  cases.forEach((value) => test(name.replace('%s', value), () => fn(value)));
