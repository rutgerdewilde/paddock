/**
 * Browser walkthrough of the studio, the way someone building a bot would use it: create a bot, fill it in,
 * add a step and a way out, try a phrase, add the safety pack, write and run a test.
 *
 * Needs Playwright (npm i -D playwright && npx playwright install chromium) and a running studio:
 *   npm run studio            (in one terminal)
 *   node scripts/studio-walkthrough.cjs
 */
const { chromium } = require('playwright');
const S = process.env.SHOTS; // optional: a folder for screenshots
const URL = process.env.STUDIO_URL ?? 'http://localhost:5173';
const log = (...a) => console.log(...a);
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  p.on('pageerror', e => errors.push('pageerror: ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  const status = async () => (await p.textContent('.save')).trim();
  const settle = async () => { await p.waitForFunction(() => document.querySelector('.save')?.textContent?.startsWith('Saved'), null, { timeout: 8000 }); };

  await p.goto(URL + '/');
  await p.fill('input[placeholder^="For example: Bike shop"]', 'Bike shop sales');
  await p.click('text=Create the bot');
  await p.waitForSelector('.step-card');
  log('1 created:', await status());

  // The bot
  await p.click('.sidenav >> text=The bot');
  await p.fill('textarea >> nth=0', 'Help customers of a bike shop find the right bike.');
  await p.fill('textarea >> nth=1', 'People looking to buy a bicycle.');
  await settle();
  log('2 bot filled:', await status());

  // Step start: instruction, then a new step and a way out
  await p.click('.sidenav >> text=Steps');
  await p.click('.step-card >> nth=0');
  await p.fill('textarea >> nth=0', 'Ask what the customer will use the bike for and their budget. One question at a time.');
  await settle();
  log('3 instruction:', await status());
  await p.click('text=All steps');
  await p.click('text=Add a step');
  const id = p.locator('.field:has(> label:text-is("Name")) input').first();
  await id.waitFor();
  await id.fill('suggest_a_bike');
  await id.press('Enter');
  await p.waitForTimeout(300);
  log('4 renamed to:', await p.textContent('.panel__head--step h2'));
  await p.fill('textarea >> nth=0', 'Suggest one or two kinds of bike that fit what the customer told you.');
  await p.fill('input[placeholder^="For example: find out"]', 'Suggest a bike');
  await settle();
  // back to start, add a way out to suggest_a_bike when the model judges it's time
  await p.click('text=All steps');
  await p.click('.step-card >> nth=0');
  await p.fill('input[aria-label="New information"]', 'what the bike is for');
  await p.click('.field:has-text("Information collected here") >> text=Add');
  await p.locator('section.ways > button.button', { hasText: 'Add a way out' }).click();
  await p.waitForSelector('.order__editor .way');
  await p.selectOption('.order__editor .way__sentence select', 'suggest_a_bike');
  await p.selectOption('.order__editor .condition__head select', 'signal');
  await p.fill('input[aria-label="What the model judges"]', 'the customer has said what the bike is for and their budget');
  await settle();
  log('5 way out added:', await status());
  log('  signal shown as:', (await p.textContent('.signal-name')).trim());
  log('  way out reads:', (await p.textContent('.order__editor .order__text, .order__item:has(.order__editor) .order__text')).replace(/\s+/g, ' ').trim());
  await p.waitForTimeout(800);
  if (S) await p.screenshot({ path: S + '/way-out.png', fullPage: true });

  // Phrases tester
  await p.click('.sidenav >> text=Phrases');
  await p.fill('input[placeholder="Type what a user might say"]', 'Ok, goodbye then');
  log('6 tester:', (await p.textContent('.tester__result')).trim());

  // Safety pack
  await p.click('.sidenav >> text=Safety and boundaries');
  await p.click('text=Add the safety pack');
  await p.waitForSelector('.notice');
  log('7 pack:', (await p.textContent('.notice')).slice(0, 90));
  await settle();
  await p.waitForTimeout(800);
  if (S) await p.screenshot({ path: S + '/safety.png' });

  // Test
  await p.click('.sidenav >> text=Tests');
  await p.click('text=Add a test');
  await p.fill('input[placeholder="What this test checks"]', 'Saying goodbye ends the conversation');
  await p.fill('input[placeholder="The user says…"]', 'Ok, goodbye');
  await p.selectOption('.test__turn select', 'end');
  await settle();
  await p.click('text=Run all tests');
  await p.waitForSelector('.notice');
  log('8 tests:', (await p.textContent('.notice')).trim());
  if (S) await p.screenshot({ path: S + '/tests.png' });

  log('final:', await status());
  log('issues side:', (await p.textContent('.side-panel__summary')).trim());
  log(errors.join('\n') || 'no browser errors');
  const ok = (await status()) === 'Saved. The bot can run.' && errors.length === 0;
  log(ok ? 'WALKTHROUGH PASSED' : 'WALKTHROUGH FAILED');
  if (!ok) process.exitCode = 1;
  await b.close();
})().catch(e => { console.error('FLOW FAILED:', e.message); process.exit(1); });
