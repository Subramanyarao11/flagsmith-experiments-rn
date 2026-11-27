/* global ACTION, MODE, VARIANT, http, output */

function check(action) {
  const result = http.post('http://127.0.0.1:8001/' + action, {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: MODE,
      variant: VARIANT,
      shopper: output.shopper,
    }),
  });
  if (result.status !== 200) {
    throw new Error(action + ': ' + result.body);
  }
  return result.body;
}

if (ACTION === 'after-relaunch') {
  for (let wait = 0; wait < 3; wait++) {
    check('wait-open');
  }
}
const evidence = check(ACTION);
console.log(ACTION + ': ' + evidence);
