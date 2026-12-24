// Self-check for build pinning and missing assets — run: node src/buildPin.check.js
// Fails if a pod with APP_BUILD_ID serves anything but builds/<id>/index.html on SPA routes,
// if unpinned pods stop proxying, or if a missing /assets file comes back as the SPA page instead of a 404.
const assert = require('assert')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')

const PINNED = '<html><script type="module" src="/assets/js/index-pinned.js"></script>pinned</html>'
const ROOT = '<html><script type="module" src="/assets/js/index-root.js"></script>root</html>'
const BUNDLE = 'Fu="prod",Cfe="key",Ct={ENV:Fu,CAPTCHA_SITE_KEY:Cfe}'

function listenUpstream() {
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            if (req.url === '/builds/b1/index.html') {
                res.writeHead(200, { 'Content-Type': 'text/html' })
                return res.end(PINNED)
            }
            if (req.url === '/assets/js/index-pinned.js' || req.url === '/assets/js/index-root.js') {
                res.writeHead(200, { 'Content-Type': 'text/javascript' })
                return res.end(BUNDLE)
            }
            // Like CloudFront: anything else (missing assets included) gets the SPA page
            res.writeHead(200, { 'Content-Type': 'text/html' })
            res.end(ROOT)
        })

        server.listen(0, '127.0.0.1', () => resolve(server))
    })
}

function startProxy(serverUrl, extraEnv) {
    const env = Object.assign({}, process.env, {
        SERVER_URL: serverUrl,
        PROXY_PORT: '0',
        APP_PROXY_CACHE_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'app-proxy-pin-'))
    }, extraEnv)
    if (!extraEnv.APP_BUILD_ID) delete env.APP_BUILD_ID
    const child = spawn(process.execPath, ['src/server.js'], { cwd: path.join(__dirname, '..'), env, stdio: ['ignore', 'pipe', 'pipe'] })
    let logs = ''

    child.logs = () => logs
    child.port = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('proxy did not listen\n' + logs)), 10000)
        const onChunk = (chunk) => {
            logs += chunk
            const match = logs.match(/App-proxy server started on (\d+)/)
            if (match) { clearTimeout(timer); resolve(Number(match[1])) }
        }
        child.stdout.on('data', onChunk)
        child.stderr.on('data', onChunk)
    })
    return child
}

function get(port, route) {
    return new Promise((resolve, reject) => {
        http.get({ hostname: '127.0.0.1', port, path: route, timeout: 5000 }, (res) => {
            const chunks = []
            res.on('data', (c) => chunks.push(c))
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }))
        }).on('error', reject)
    })
}

async function ready(port) {
    for (let i = 0; i < 50; i++) {
        if ((await get(port, '/readyz').catch(() => ({}))).status === 200) return
        await new Promise((r) => setTimeout(r, 200))
    }
    throw new Error('proxy never became ready')
}

function stop(child) {
    return new Promise((resolve) => {
        if (child.exitCode !== null) return resolve()
        const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
        child.once('exit', () => { clearTimeout(timer); resolve() })
        child.kill('SIGTERM')
    })
}

;(async () => {
    const upstream = await listenUpstream()
    const base = 'http://127.0.0.1:' + upstream.address().port
    const pinned = startProxy(base, { APP_BUILD_ID: 'b1' })
    const unpinned = startProxy(base, {})

    try {
        const pinnedPort = await pinned.port
        const unpinnedPort = await unpinned.port
        await ready(pinnedPort)
        await ready(unpinnedPort)

        const spa = await get(pinnedPort, '/settings')
        assert.strictEqual(spa.status, 200)
        assert.ok(spa.body.includes('pinned'), 'pinned pod must serve builds/<id>/index.html on SPA routes')
        assert.strictEqual(spa.headers['cache-control'], 'no-cache', 'index.html must not be cached')
        assert.strictEqual(spa.headers['x-robots-tag'], 'noindex', 'app routes stay out of search')
        assert.strictEqual((await get(pinnedPort, '/login')).headers['x-robots-tag'], undefined, '/login stays indexable')

        const unpinnedSpa = await get(unpinnedPort, '/settings')
        assert.ok(unpinnedSpa.body.includes('root'), 'unpinned pods keep proxying the root index.html')

        const missing = await get(pinnedPort, '/assets/js/gone-123.js')
        assert.strictEqual(missing.status, 404, 'missing asset must be a 404, not the SPA page')

        const present = await get(pinnedPort, '/assets/js/index-pinned.js')
        assert.strictEqual(present.status, 200)
        assert.strictEqual(present.body, BUNDLE)
        console.log('buildPin.check OK')
    } catch (err) {
        console.error(err.message + '\n--- pinned logs\n' + pinned.logs() + '\n--- unpinned logs\n' + unpinned.logs())
        process.exitCode = 1
    } finally {
        await stop(pinned)
        await stop(unpinned)
        upstream.close()
    }
})()
