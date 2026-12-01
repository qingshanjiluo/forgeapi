# src-fetch 源码获取

抓网页内的 JS/CSS 文件原文，或直接取指定 URL 的源码文件。

## 何时用

- 要某站点的 `.js`/`.css` 原文（逆向前端、看接口字段、抓签名逻辑）
- 取 GitHub raw / CDN 上的源码文件
- 枚举页内 `<script src>` 清单 + 逐个取内容

## 参数

| 参数 | 说明 |
| --- | --- |
| `url` | 页地址（page 模式）或文件地址（direct 模式） |
| `mode` | `page`=枚举页内资源（默认）；`direct`=只取 url 本身 |
| `kinds` | `js,css`（默认都抓） |
| `fetchContent` | 是否取原文（false 只列清单） |
| `maxFiles` | 最多抓几个（默认 20） |
| `save` | 存到 dataDir/src/，返回路径 |
| `inline` | 抓内联 `<script>`（无 src）内容 |
| `includeFull` | 结果带全文（吃上下文，大文件慎用） |

## 例子

```bash
# 枚举 + 抓某页所有 js/css 原文
forge run src-fetch -p "url=https://site.com"

# 只列清单不抓原文
forge run src-fetch -p "url=https://site.com,fetchContent=false"

# 直接取某 CDN 文件
forge run src-fetch -p "url=https://cdn.example.com/a.js,mode=direct,save=true"
```
