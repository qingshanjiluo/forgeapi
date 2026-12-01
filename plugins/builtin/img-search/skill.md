# img-search 图片搜索（多渠道）

多引擎图片搜索，渲染抓原图直链，按 URL 去重合并。

## 渠道

| 渠道 | 说明 |
| --- | --- |
| `bing` | Bing Images（渲染抓 `iusc.m.murl` 原图直链，默认开） |
| `duckduckgo` | DDG Images（渲染抓图） |
| `yandex` | Yandex Images（渲染抓 `origin img`） |
|  | Google Images 本机常被拦，本插件不做（避免静默空） |

## 参数

| 参数 | 说明 |
| --- | --- |
| `query` | 图片查询词 |
| `channels` | 逗号分隔渠道（默认 `bing,duckduckgo`） |
| `limit` | 每渠道条数（默认 15） |
| `download` | 把原图下载到 dataDir/imgsearch/（默认 false 只返 URL） |

## 例子

```bash
# 双渠道图搜
forge run img-search -p "query=贵州茅台 logo"

# 三渠道 + 下载
forge run img-search -p "query=neko, channels=bing,duckduckgo,yandex, download=true"
```

## 注意

- 全渠道失败时 `ok:false` + `data.渠道错误` 列原因，不静默空
- Yandex 本机常撞验证码 → 报错会写进渠道错误，不影响其它渠道
