// Browser stand-in for the Node built-ins imported by ../../src/cache/index.js
// (aliased in vite.config.js). The playground only uses the in-memory cache,
// so the file and shared-module cache stores that need these never run; if
// they did, they would fail loudly instead of misbehaving.

function unavailable(name) {
  return () => {
    throw new Error(`${name} is not available in the browser.`)
  }
}

export const readFileSync = unavailable('fs.readFileSync')
export const mkdir = unavailable('fs.mkdir')
export const rename = unavailable('fs.rename')
export const writeFile = unavailable('fs.writeFile')
export const dirname = unavailable('path.dirname')
// Called when src/cache/index.js loads, so it must return a function.
export const createRequire = () => unavailable('require')
