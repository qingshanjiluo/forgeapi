# img-crawl 图片爬取

从页面/站点枚举 `<img>` 并批量下载，含懒加载图。

## 何时用

- 抓某页/某图站的全部图片
- 按域名过滤（只留某 CDN 的图）
- 按最小尺寸过滤掉小图标
- 批量存盘或返回 base64 给 AI 看图

## 参数

| 参数 | 说明 |
| --- | --- |
| `url` | 目标页 |
| `scroll` | 向下滚动触发懒加载次数（默认 3，每次 +800px） |
| `domain` | 只留该域名下的图 |
| `minW`/`minH` | 最小宽/高（过滤小图） |
| `max` | 最多取多少张（默认 30） |
| `download` | 是否下载到 dataDir/imgs/（默认 true） |
| `output` | `path`=存盘返路径；`base64`=返 base64（小图）；`url`=只返原 URL |
| `maxBase64Bytes` | output=base64 单图上限（默认 300000，超了转 URL） |

## 例子

```bash
# 抓某页所有图存盘
forge run img-crawl -p "url=https://example.com/gallery"

# 只要大图 + 只留某 CDN
forge run img-crawl -p "url=https://site.com, minW=400, domain=cdn.example.com, max=20"

# 返回 base64 给模型看图
forge run img-crawl -p "url=https://site.com, output=base64, max=5"
```
