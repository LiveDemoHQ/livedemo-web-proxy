// The app bakes config.json into the entry bundle. A dev build minifies it to
// `{ENV:Name,CAPTCHA_SITE_KEY:` with `Name="dev"` nearby. Vite dev serves the
// same object as /config.json. Either one must not be cached.

const escapeRegExp = function (value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const sourcesToCheck = function (html) {
  if (typeof html !== 'string') return []

  const srcs = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/gi)].map(match => match[1])
  const paths = []

  for (const src of srcs) {

    if (src.startsWith('/assets/')) {

      paths.push(src)
    } else if (src.startsWith('./assets/')) {

      paths.push(src.slice(1))
    }
  }

  const devServer = html.includes('/@vite/client') || srcs.some(src => /^(?:\.\/|\/)(?:src\/)?index\.js$/.test(src))

  if (devServer) {

    paths.push('/config.json')
  }

  return paths
}

const readAppEnv = function (source) {
  if (!source) return []

  if (typeof source === 'object') {

    return typeof source.ENV === 'string' ? [source.ENV] : []
  }

  if (typeof source !== 'string') return []

  const found = []

  for (const match of source.matchAll(/"ENV"\s*:\s*"(dev|prod|staging|local)"/g)) {

    found.push(match[1])
  }

  for (const match of source.matchAll(/\{ENV:"(dev|prod|staging|local)"/g)) {

    found.push(match[1])
  }

  for (const match of source.matchAll(/\{ENV:([A-Za-z_$][\w$]*),CAPTCHA_SITE_KEY:/g)) {
    const assigned = source.match(new RegExp('(?:^|[^\\w$])' + escapeRegExp(match[1]) + '="(dev|prod|staging|local)"'))

    if (assigned) {

      found.push(assigned[1])
    }
  }

  return found
}

const isDevConfig = function (source) {
  return readAppEnv(source).includes('dev')
}

module.exports = {
  sourcesToCheck,
  readAppEnv,
  isDevConfig
}
