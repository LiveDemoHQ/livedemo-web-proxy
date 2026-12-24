// Self-check for app page config detection — run: node src/helpers/appPageConfig.check.js
// Fails if a dev-config bundle or Vite dev config.json would be treated as safe,
// or if the current web-app production bundle is classified as dev.
const assert = require('assert')
const fs = require('fs')
const path = require('path')
const { sourcesToCheck, readAppEnv, isDevConfig } = require('./appPageConfig')

const prodBundle = 'Fu="prod",Cfe="key",Ct={ENV:Fu,CAPTCHA_SITE_KEY:Cfe,SERVER_URL:Wq}'
const prodWithSentry = 'Fu="prod",Cfe="key",dsn="https://abc@o1.ingest.sentry.io/1",Ct={ENV:Fu,CAPTCHA_SITE_KEY:Cfe,SENTRY_DSN:dsn}'
const devBundle = 'Fu="dev",Cfe="key",Ct={ENV:Fu,CAPTCHA_SITE_KEY:Cfe,SERVER_URL:Wq}'
const prodHtml = '<html><script type="module" crossorigin src="/assets/js/index-f0e74630.js"></script></html>'
const devServerHtml = '<html><script type="module" src="/@vite/client"></script><script type="module" src="/index.js"></script></html>'

assert.deepStrictEqual(sourcesToCheck(prodHtml), ['/assets/js/index-f0e74630.js'], 'prod entry bundle is fetched')
assert.deepStrictEqual(sourcesToCheck('<html><script src="https://www.google.com/recaptcha/api.js"></script>' + prodHtml.slice(6)), ['/assets/js/index-f0e74630.js'], 'third-party scripts are skipped')
assert.deepStrictEqual(sourcesToCheck(devServerHtml), ['/config.json'], 'vite dev server config is fetched')
assert.deepStrictEqual(readAppEnv(prodBundle), ['prod'], 'minified prod config is read')
assert.deepStrictEqual(readAppEnv(devBundle), ['dev'], 'minified dev config is read')
assert.deepStrictEqual(readAppEnv(prodWithSentry), ['prod'], 'minified prod config with Sentry is read')
assert.strictEqual(isDevConfig(prodWithSentry), false, 'a Sentry DSN does not look like a dev config')
assert.strictEqual(isDevConfig(prodBundle), false, 'prod bundle is allowed')
assert.strictEqual(isDevConfig(devBundle), true, 'dev bundle is rejected')
assert.strictEqual(isDevConfig('{"ENV":"dev","CAPTCHA_SITE_KEY":""}'), true, 'dev config.json is rejected')
assert.strictEqual(isDevConfig('{"ENV":"prod","CAPTCHA_SITE_KEY":""}'), false, 'prod config.json is allowed')
assert.strictEqual(isDevConfig('{"ENV":"staging"}'), false, 'staging config is allowed')
assert.strictEqual(isDevConfig('<html>ok</html>'), false, 'a page with no config is not dev')

const distIndex = path.resolve(__dirname, '../../../livedemo-web-app/dist/index.html')

if (fs.existsSync(distIndex)) {
  const html = fs.readFileSync(distIndex, 'utf8')
  const src = html.match(/src="(\/assets\/js\/[^"]+\.js)"/)

  assert.ok(src, 'web-app dist index.html links an entry bundle')
  const js = fs.readFileSync(path.join(path.dirname(distIndex), src[1].slice(1)), 'utf8')
  const envs = readAppEnv(js)

  assert.ok(envs.includes('prod'), 'web-app dist entry bundle is prod config')
  assert.strictEqual(isDevConfig(js), false, 'web-app dist entry bundle is not dev config')
  assert.deepStrictEqual(sourcesToCheck(html).filter(assetPath => assetPath.startsWith('/assets/js/index-')), [src[1]], 'web-app dist entry is the script that gets checked')
}

console.log('appPageConfig.check OK')
