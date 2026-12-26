import test from 'node:test'
import assert from 'node:assert/strict'
import { serveFrontend } from '../src/handlers/frontend.js'

const sha = 'a'.repeat(40)
for (const [ref, status, retry] of [[sha, 503, true], [sha, 0, true], [sha, 404, false], ['main', 503, false], [sha, 200, false]]) {
  test(`theme origin ${ref.slice(0, 5)} status ${status}`, async t => {
    const calls = []
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      calls.push(url)
      if (calls.length === 1) {
        if (!status) throw new Error('network error')
        return new Response('primary', { status })
      }
      assert.equal(init.headers.Accept, 'application/vnd.github.raw+json')
      return new Response('backup')
    })
    const result = await serveFrontend(new Request('https://example.org/assets/site.css'), {}, {
      theme_url: `https://github.com/owner/theme/tree/${ref}/dist`
    })
    assert.equal(result.status, retry ? 200 : status)
    assert.equal(calls.length, retry ? 2 : 1)
    if (retry) {
      assert.equal(calls[1], `https://api.github.com/repos/owner/theme/contents/dist/assets/site.css?ref=${ref}`)
      assert.equal(await result.text(), 'backup')
      assert.match(result.headers.get('Content-Type'), /^text\/css/)
    }
  })
}
