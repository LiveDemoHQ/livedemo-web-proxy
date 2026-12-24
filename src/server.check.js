// Self-check for proxy health probes — run: node src/server.check.js
// Fails if /healthz waits on the upstream, /readyz goes ready before the app index is cached,
// or SIGTERM does not let the process drain and exit.
const assert = require('assert')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')

function status(port, route) {
    return new Promise((resolve, reject) => {
        const req = http.get({ hostname: '127.0.0.1', port, path: route, timeout: 1000 }, (res) => {
            res.resume()
            res.on('end', () => resolve(res.statusCode))
        })

        req.on('error', reject)
        req.on('timeout', () => {
            req.destroy()
            reject(new Error('timeout'))
        })
    })
}

function header(port, route, name) {
    return new Promise((resolve, reject) => {
        http.get({ hostname: '127.0.0.1', port, path: route, timeout: 1000 }, (res) => {
            res.resume()
            resolve(res.headers[name])
        }).on('error', reject)
    })
}

function robotsHeader(port, route) {
    return new Promise((resolve, reject) => {
        http.get({ hostname: '127.0.0.1', port, path: route, timeout: 1000 }, (res) => {
            res.resume()
            resolve(res.headers['x-robots-tag'])
        }).on('error', reject)
    })
}

async function waitFor(port, route, expected) {
    let last = 'no response'

    for (let i = 0; i < 40; i++) {
        try {
            last = await status(port, route)
            if (last === expected) return
        } catch (err) {
            last = err.message
        }

        await new Promise((resolve) => setTimeout(resolve, 200))
    }

    throw new Error(route + ' expected ' + expected + ', last was ' + last)
}

function startProxy(serverUrl) {
    const child = spawn(process.execPath, ['src/server.js'], {
        cwd: path.join(__dirname, '..'),
        env: Object.assign({}, process.env, {
            SERVER_URL: serverUrl,
            PROXY_PORT: '0',
            APP_PROXY_CACHE_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'app-proxy-'))
        }),
        stdio: ['ignore', 'pipe', 'pipe']
    })
    let logs = ''

    child.logs = () => logs
    child.port = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('proxy did not listen\n' + logs)), 10000)
        const onChunk = (chunk) => {
            logs += chunk
            const match = String(logs).match(/App-proxy server started on (\d+)/)

            if (!match) return

            clearTimeout(timer)
            resolve(Number(match[1]))
        }

        child.stdout.on('data', onChunk)
        child.stderr.on('data', onChunk)
        child.once('exit', (code) => reject(new Error('proxy exited ' + code + '\n' + logs)))
    })

    return child
}

function stop(child) {
    return new Promise((resolve) => {
        if (child.exitCode !== null) return resolve(child.exitCode)

        const timer = setTimeout(() => child.kill('SIGKILL'), 5000)

        child.once('exit', (code) => {
            clearTimeout(timer)
            resolve(code)
        })
        child.kill('SIGTERM')
    })
}

function listenUpstream() {
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/html' })
            res.end('<html>ok</html>')
        })

        server.listen(0, '127.0.0.1', () => resolve(server))
    })
}

function request(port, method, route) {
    return new Promise((resolve, reject) => {
        const req = http.request({ hostname: '127.0.0.1', port, path: route, method, timeout: 10000 }, (res) => {
            const chunks = []

            res.on('data', (chunk) => chunks.push(chunk))
            res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }))
        })

        req.on('error', reject)
        req.on('timeout', () => {
            req.destroy()
            reject(new Error('timeout'))
        })
        req.end()
    })
}

function listenApp(mode) {
    const html = '<html><script type="module" src="/assets/js/index-app.js"></script></html>'
    const bundle = {
        dev: 'Fu="dev",Cfe="key",Ct={ENV:Fu,CAPTCHA_SITE_KEY:Cfe}',
        prod: 'Fu="prod",Cfe="key",Ct={ENV:Fu,CAPTCHA_SITE_KEY:Cfe}'
    }

    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            if (req.url.startsWith('/assets/')) {
                res.writeHead(200, { 'Content-Type': 'text/javascript' })
                res.end(bundle[mode.value])
                return
            }

            res.writeHead(200, { 'Content-Type': 'text/html' })
            res.end(html)
        })

        server.listen(0, '127.0.0.1', () => resolve(server))
    })
}

;(async () => {
    const cold = startProxy('http://127.0.0.1:9')
    const coldPort = await cold.port

    try {
        await waitFor(coldPort, '/healthz', 200)
        await waitFor(coldPort, '/readyz', 503)
        const stillCold = await status(coldPort, '/readyz')

        assert.strictEqual(stillCold, 503, 'readyz must stay 503 while the app index fetch is failing')
        const coldExit = await stop(cold)

        assert.strictEqual(coldExit, 0, 'SIGTERM should drain and exit 0\n' + cold.logs())
    } catch (err) {
        await stop(cold)
        throw new Error(err.message + '\n' + cold.logs())
    }

    const upstream = await listenUpstream()
    const warm = startProxy('http://127.0.0.1:' + upstream.address().port)
    const warmPort = await warm.port

    try {
        await waitFor(warmPort, '/healthz', 200)
        await waitFor(warmPort, '/readyz', 200)
        assert.strictEqual(await robotsHeader(warmPort, '/livedemos/x/assets/a.js'), 'noindex, indexifembedded', 'demo pages are noindex, indexifembedded')
        assert.strictEqual(await robotsHeader(warmPort, '/agents/x'), 'noindex, indexifembedded', 'agent pages are noindex, indexifembedded')
        assert.strictEqual(await robotsHeader(warmPort, '/other'), undefined, 'other paths get no robots header')
        assert.strictEqual(await header(warmPort, '/livedemos/x', 'cache-control'), 'public, max-age=0, s-maxage=60', 'demo pages stay at most 60 s at the CDN')
        // The upstream answers every path with HTML, like CloudFront's SPA function
        assert.strictEqual(await status(warmPort, '/llms.txt'), 404, 'a file URL answered with the SPA page is a 404')
        assert.strictEqual(await status(warmPort, '/.well-known/ai-catalog.json'), 404, 'missing .well-known JSON is a 404')
        assert.strictEqual(await status(warmPort, '/.well-known/agent'), 404, 'any .well-known path answered with HTML is a 404')
        assert.strictEqual(await status(warmPort, '/workspace/a/storydemo/b'), 200, 'SPA routes still get the page')
        assert.strictEqual(await status(warmPort, '/page.html?x=a.json'), 200, '.html paths and query strings are not file URLs')
        process.kill(warm.pid, 'SIGUSR2')
        await waitFor(warmPort, '/readyz', 503)
        const alive = await status(warmPort, '/healthz')

        assert.strictEqual(alive, 200, 'liveness stays up while the pod is draining')
        const warmExit = await stop(warm)

        assert.strictEqual(warmExit, 0, 'SIGTERM should drain and exit 0\n' + warm.logs())
    } catch (err) {
        await stop(warm)
        throw new Error(err.message + '\n' + warm.logs())
    } finally {
        upstream.close()
    }

    const mode = { value: 'dev' }
    const appUpstream = await listenApp(mode)
    const guarded = startProxy('http://127.0.0.1:' + appUpstream.address().port)
    const guardedPort = await guarded.port

    try {
        await waitFor(guardedPort, '/healthz', 200)
        const devRefresh = await request(guardedPort, 'POST', '/internal/refresh-app-cache')

        assert.strictEqual(devRefresh.status, 502, 'refresh fails when the page bundle is dev config\n' + devRefresh.body)
        assert.ok(devRefresh.body.includes('dev config'), 'refresh reports the dev config\n' + devRefresh.body)
        assert.strictEqual(await status(guardedPort, '/readyz'), 503, 'a dev-config page must not become ready')

        mode.value = 'prod'
        const prodRefresh = await request(guardedPort, 'POST', '/internal/refresh-app-cache')

        assert.strictEqual(prodRefresh.status, 200, 'refresh accepts a prod-config page\n' + prodRefresh.body + '\n' + guarded.logs())
        assert.ok(prodRefresh.body === 'refreshed\n' || prodRefresh.body === 'unchanged\n', 'prod page is cached\n' + prodRefresh.body)
        await waitFor(guardedPort, '/readyz', 200)

        mode.value = 'dev'
        const blocked = await request(guardedPort, 'POST', '/internal/refresh-app-cache')

        assert.strictEqual(blocked.status, 502, 'refresh fails again when the page switches to dev config')
        assert.strictEqual(await status(guardedPort, '/readyz'), 200, 'the last prod page stays cached')

        mode.value = 'prod'
        const unchanged = await request(guardedPort, 'POST', '/internal/refresh-app-cache')

        assert.strictEqual(unchanged.body, 'unchanged\n', 'the rejected dev fetch did not replace the cached page')
    } catch (err) {
        await stop(guarded)
        throw new Error(err.message + '\n' + guarded.logs())
    } finally {
        await stop(guarded)
        appUpstream.close()
    }

    console.log('server.check OK')
})().catch((err) => {
    console.error(err)
    process.exit(1)
})
