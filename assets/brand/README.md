# assets/brand

HailIt 的标志源文件，全仓库只有这一份。标志属于 Causally 产品家族（复古未来）：岸边的灯塔在一轮绿色日食前，把光送向右方。日食的位置、半径、光晕与圆角和 SayIt、JellIt、GleanIt 完全相同，身份色 `#5FB89A`。

| 文件 | 用途 |
|---|---|
| `hailit-rounded.svg` | 圆角方块。桌面页、官网、Linux 图标与各尺寸 PNG、ICO 的源 |
| `hailit-square.svg` | 满版方底。apple-touch-icon 的源（iOS 自己切圆角） |
| `hailit-adaptive.svg` | 1536 扩展画布，中央 1024 是可见区。给会自己裁形状的系统 |
| `hailit-mono.svg` | 白色单色剪影，给只收单色图标的场合 |
| `build-icons.mjs` | 从上面的 SVG 重出全部图标，生成物入库 |

要用标志的地方引用这里的文件，或在 `build-icons.mjs` 里加一项输出；不在代码里另画。`test/brand.test.ts` 会拦住走样的副本。

重出全部图标：

```bash
PLAYWRIGHT_MODULE=<playwright 的 index.mjs 路径> node assets/brand/build-icons.mjs
```
