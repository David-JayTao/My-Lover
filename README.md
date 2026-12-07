# To My Lover

给宝宝做的小网页、小动画。
不是模板，也不是一次性贺卡 —— 每一份都是单独设计、单独建模、反复截图调出来的。

这个仓库里现在有两个互相独立的作品，各自可以单独运行、单独修改：

| | 作品 | 目录 | 一句话 |
| --- | --- | --- | --- |
| 🌙 | **七夕** | [`qixi/`](qixi/) | 深蓝夜空里，粒子被吸引成一颗心，蓝色光蝶绕飞。2026 七夕。 |
| 🎂 | **生日** | [`birthday/`](birthday/) | 象牙白影棚里一座真实 3D 奶油蛋糕，五幕叙事。2026.12.20。 |

![七夕](qixi/6ff47ac43b451a3584eef7f9b96ab70a.png)
![生日](birthday/screenshots/02-reveal.jpg)

---

## 运行

两个项目都是独立的 Vite + Three.js 工程，依赖各装各的。

```bash
# 七夕
cd qixi
npm install
npm run dev          # → http://localhost:5173
npm run build && npm run preview   # → http://localhost:4173

# 生日
cd birthday
npm install
npm run dev          # → http://127.0.0.1:5175
npm run build && npm run preview   # → http://127.0.0.1:4175
```

> `dist/index.html` 不能直接用 `file://` 打开（ES module 会被 CORS 拦住），
> 用 `npm run preview` 或任意静态服务器。

推荐浏览器：Chrome / Edge（最新版）。两个作品都做了移动端适配与降级方案。

---

## 目录结构

```
My-Lover/
├── README.md                  ← 你在这里
├── .gitignore
│
├── qixi/                      ← 七夕 · 粒子爱心与蓝色光蝶
│   ├── README.md              （时间轴 / 性能 / QA 说明都在里面）
│   ├── index.html
│   ├── src/
│   │   ├── config.js          ★ 文案、配色、粒子数、相机、时间轴
│   │   ├── main.js
│   │   ├── core/              timeline / easing / postfx
│   │   ├── scene/             heart / butterflies / stars / dust / backdrop / glow
│   │   ├── ui/overlay.js
│   │   └── style.css
│   └── qa/                    Playwright 视觉验收与性能探针
│
└── birthday/                  ← 生日 · 一座 3D 奶油蛋糕
    ├── README.md              （设计说明 / 迭代记录 / 验收结果都在里面）
    ├── index.html
    ├── public/fonts/          自托管字体子集（中文只打包用到的字）
    ├── screenshots/           展示截图（高清原图在本地 screenshots/full/，不入库）
    ├── src/
    │   ├── config.js          ★ 日期、全部文案、色板、镜头、时间轴
    │   ├── main.js
    │   ├── core/              show / easing / postfx
    │   ├── scene/             stage / cake / candles / petals / textures
    │   ├── ui/                overlay / audio
    │   └── style.css
    ├── scripts/               字体子集、截图、诊断等工具
    └── qa/                    Playwright 交互 + 视觉 + 生产构建验收
```

---

## 一点共同的设计

两个作品的写法其实是同一套思路，只是风格完全相反：

- **画面 = 时间的纯函数**。`sampleShow(phase, time)` 返回某一帧的完整快照，
  渲染层只负责把它画出来。所以 Replay、暂停、拖到任意一帧截图都不会漂移。
- **配置与渲染分离**。所有文案、日期、颜色、节奏都在各自的 `src/config.js`，
  改字不用碰 Three.js。
- **不用现成素材**。粒子、蝶翼、奶油、海绵、缎带、草莓种子、光斑、音效，
  全部是程序化生成或 WebAudio 实时合成。
- **都做过截图驱动的迭代**。七夕是深蓝/冷光/粒子，生日是象牙白/暖光/实体建模；
  两边都有一个 `qa/` 目录，用 Playwright 在真实浏览器里定点截图验收。

---

## 说明

- 两个作品互不依赖，删掉任何一个另一个都能跑。
- 声音都不自动播放（生日那版有可选的合成音效开关）。
- 仓库里不放 `node_modules` / `dist` / QA 截图与高清原图，都可以用命令重新生成。

**愿今夜的星光，替我落在你身边。**
**也愿新的一岁，所有美好都如期而至。**
