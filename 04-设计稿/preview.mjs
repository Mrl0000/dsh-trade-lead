// 原型预览用静态服务器。只在本机回环地址上监听，只读当前目录。
// 用法：node preview.mjs [port]
// 浏览器打开 http://127.0.0.1:<port>/关键人档案改版-prototype.html
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize, sep } from 'node:path'

const root = import.meta.dirname
const port = Number(process.argv[2] || 8731)

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2'
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1')
    let pathname = decodeURIComponent(url.pathname)
    if (pathname === '/') pathname = '/关键人档案改版-prototype.html'
    // 目录穿越防护：规范化后必须仍在 root 之内
    const target = normalize(join(root, pathname))
    if (target !== root && !target.startsWith(root + sep)) {
      res.writeHead(403).end('forbidden')
      return
    }
    const info = await stat(target)
    if (!info.isFile()) {
      res.writeHead(404).end('not found')
      return
    }
    const body = await readFile(target)
    res.writeHead(200, {
      'content-type': TYPES[extname(target).toLowerCase()] || 'application/octet-stream',
      'content-length': body.length,
      'cache-control': 'no-store'
    })
    res.end(body)
  } catch {
    res.writeHead(404).end('not found')
  }
}).listen(port, '127.0.0.1', () => {
  console.log(`preview: http://127.0.0.1:${port}/`)
})
