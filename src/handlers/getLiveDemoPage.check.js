// Self-check for the two public demo pages — run: node src/handlers/getLiveDemoPage.check.js
// Fails if a demo name can inject markup into the page, or a draft leaks its name or screenshot.
const assert = require('assert')
const plain = require('./getLiveDemoPage')
const linked = require('./getLiveDemoWithLinkPage')

const SPA = '<!doctype html><html><head><title>LiveDemo</title></head><body></body></html>'
const HOSTILE = '</script><script>alert(document.domain)</script>'

const story = (extra) => ({
  _id: 'a'.repeat(24), workspaceId: 'b'.repeat(24), name: 'Tour', isPublished: true,
  createdAt: new Date(), updatedAt: new Date(), custom: { variables: [] },
  screens: [{ steps: [], type: 'Screen_Screenshot', imageUrl: 'https://x/shot.png', width: 1600, height: 900 }],
  ...extra,
})

async function run(handler, doc) {
  const Models = {
    // Behaves like Mongo for the one filter that matters here
    Story: { findOne: (query) => {
      const published = query.isPublished === undefined || query.isPublished === doc.isPublished
      const live = query.deletedAt === undefined || !doc.deletedAt
      const found = published && live ? doc : null
      const chain = { populate: () => chain, lean: async () => found }
      return chain
    } },
    Link: { findOne: (query) => ({ lean: async () => (query.storyId === (doc.linkStoryId || doc._id) ? { variables: [{ name: 'company', value: 'Globex' }] } : null) }) },
  }
  let body = ''
  const res = { set() {}, status() {}, send(html) { body = html } }
  await handler({ mongo: { Models }, appHtmlCache: { html: SPA }, params: { storyId: doc._id, linkId: 'c'.repeat(24) } }, res)
  return body
}

;(async () => {
  for (const [label, handler] of [['plain', plain], ['linked', linked]]) {
    const published = await run(handler, story({ name: HOSTILE }))
    assert.ok(!published.includes(HOSTILE), `${label}: name never lands raw`)
    assert.strictEqual(published.match(/<\/script>/g).length, 1, `${label}: only the JSON-LD block closes`)
    const jsonLd = published.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]
    assert.strictEqual(JSON.parse(jsonLd).name, HOSTILE, `${label}: JSON-LD keeps the exact name`)

    const draft = await run(handler, story({ name: 'Q3 acquisition plan', isPublished: false }))
    assert.strictEqual(draft, SPA, `${label}: a draft gets the plain app page`)

    const deleted = await run(handler, story({ name: 'Old pricing tour', deletedAt: new Date() }))
    assert.strictEqual(deleted, SPA, `${label}: a deleted demo gets the plain app page`)
  }

  // Real demos have steps without a popup, and popups without a title
  const steps = [{ view: { content: 'Hi {{company}}' } }, { view: { popup: {} } }, {}]
  const screens = [{ ...story().screens[0], steps }, { type: 'Screen_Page' }]
  const page = await run(linked, story({ screens }))
  assert.ok(page.includes(`rel="canonical" href="`) && page.match(/rel="canonical" href="([^"]+)"/)[1].endsWith(`/preview?link=${'c'.repeat(24)}`), 'linked: canonical is the address that plays this link')
  assert.strictEqual(await run(linked, story({ linkStoryId: 'd'.repeat(24) })), SPA, "linked: another demo's link gets the plain app page")

  console.log('getLiveDemoPage.check.js ok')
})().catch((error) => { console.error(error); process.exit(1) })
