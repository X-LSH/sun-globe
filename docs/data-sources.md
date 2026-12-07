# 数据来源、坐标系统与算法说明

本文件是「数据来源与更新日期」的完整版。界面里右下角的清单由 `data/sources.json` 驱动，
该文件在 `node tools/build-data.mjs` 时生成，含每个文件的 URL、出版方、许可、取用日期与 SHA-256 前 16 位。

---

## 1. 全球国界与海岸线

| 项 | 内容 |
|---|---|
| 原始数据 | Natural Earth, 1:50m Cultural Vectors — `Admin 0 – Countries` |
| 获取渠道 | npm `world-atlas@2.0.2` 的 `countries-50m.json`（Natural Earth 派生的 TopoJSON，未简化几何） |
| 上游地址 | https://www.naturalearthdata.com/downloads/50m-cultural-vectors/ |
| 许可 | Public Domain（Natural Earth 明确放弃版权） |
| 取用日期 | 2026-12-07 |
| 坐标系 | WGS84，经纬度十进制度 |
| 落盘文件 | `data/world-countries.topo.json`（**原样保存**，未做几何或属性改动） |

用法说明：

- 陆地填充取 TopoJSON 的 `land` 对象（GeometryCollection），避免逐国填色在争议区留缝。
- 海岸线弧段 = `land` 引用的弧段集合；内部国界 = `countries` 全部弧段减去海岸线弧段。
- **`China` / `Taiwan` / `Hong Kong` / `Macao` 四个要素不参与绘制**，改由第 2 节的数据绘制；
  同时对 Natural Earth 的国界线做「中国境内裁剪」（点在中国多边形内则该段不画），
  避免同一处出现两套国界表述。

TopoJSON 解码由 `src/render/topojson.js` 自行实现（量子化 delta 编码 + 负索引反向共享弧），
不引入 topojson-client；`tests/topojson.test.mjs` 逐项校验解码结果（坐标区间、环闭合、弧段拼接去重）。

## 2. 中国省级行政区边界

| 项 | 内容 |
|---|---|
| 数据 | 阿里云 DataV.GeoAtlas 全国省级边界（`100000_full.json`） |
| 上游地址 | https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json |
| 依据 | 民政部《中华人民共和国行政区划代码》标准区划（34 个省级行政区） |
| 许可 | 阿里云 DataV.GeoAtlas 数据服务条款 |
| 取用日期 | 2026-12-07 |
| 坐标系 | GCJ-02（火星坐标） |
| 落盘文件 | `data/china-provinces.geo.json`（**原样保存**，未改几何、未改坐标系） |

包含内容（35 个要素）：

- 34 个省级行政区：23 省、5 自治区、4 直辖市、2 特别行政区（含**台湾省**）
- 1 组南海诸岛断续线（`adcode = 100000_JD`，10 段），按原有几何绘制

`tests/data.test.mjs` 会交叉验证：34 个省级中心点是否真的落在本省多边形内、断续线是否为 10 段。

## 3. 城市坐标与人口

| 项 | 内容 |
|---|---|
| 数据 | GeoNames `cities1000`（经 npm `all-the-cities@3.1.0` 打包） |
| 上游地址 | https://download.geonames.org/export/dump/ |
| 许可 | CC BY 4.0 |
| 取用日期 | 2026-12-07 |
| 坐标 | WGS84 |
| 落盘文件 | `data/cities.json`（构建产物） |

城市清单由 `tools/city-catalog.mjs` 人工挑选（中文名、类型、所属省级行政区），
**坐标一律由脚本从 GeoNames 自动解析**（按规范化英文名 + 国家代码匹配，取同名人中人口最多者），
不手写坐标。解析失败即构建失败，不会静默生成一个错点。

构成：34 个省级行政中心 + 27 个中国主要城市 + 125 国首都 + 53 个国际城市 = 239 个点。

`tools/build-data.mjs` 的三道自检：

1. 城市名解析不到 → 报错退出；
2. 中国城市经纬度越出 [73,136]×[3,54] → 报错退出；
3. 任一省级行政区没有中心点 → 报错退出。

## 4. 太阳位置与日出日落

| 项 | 内容 |
|---|---|
| 算法来源 | NOAA Global Monitoring Laboratory — *Solar Calculator* 的 `calcdetails` 文档 |
| 文档地址 | https://gml.noaa.gov/grad/solcalc/calcdetails.html |
| 许可 | 美国政府作品，公有领域 |
| 实现 | `src/core/astro.js`，逐项对应文档里的赤纬 / 均时差 / 时角公式 |

关键实现说明：

- **日出日落求根**：不在时角公式上做 NOAA 表格里的固定点迭代，而是
  在「轨道正午 ±36 小时」窗口内以 20 分钟步长扫描太阳几何高度角，
  找到穿越视地平线（−0.833°）的区间后二分 40 次。原因是固定点迭代在高纬度
  （太阳高度角曲线与阈值相切）时不收敛，而扫描+二分对相切、极昼极夜都稳定。
- **视地平线阈值** −0.833° = 34′ 大气折射 + 16′ 太阳半径，与 NOAA / USNO 一致。
  这也正是着色器里画「日出线／日落线」用的阈值，二者共用 `HORIZON_SIN` 常量。
- **晨昏线**：着色器内按 `dot(法向量, 太阳方向) = sin(太阳高度角)` 解析求值，
  并按「当地时角正负」区分日出侧与日落侧（H<0 为上午 → 日出侧）。时角用 `atan2` 直接从屏幕片元位置求得，
  不需要预先烘焙贴图。因此改时间／改地点时晨昏线是重算的，不是插值或贴图。

精度核对（`tests/astro.test.mjs` + `npm run smoke`）：

- 与公开 NOAA 实现（api.sunrise-sunset.org）对比 18 组地点×日期，最大偏差 44 秒，17 组优于 30 秒；
- 夏至赤纬 23.4381°（当年黄赤交角 23.438°）；春分官方时刻赤纬 0.0023°；
- 日出时刻的几何高度角与 −0.833° 的偏差 < 0.0001°；
- 均时差年内极值落在 −14.2 ~ +16.4 分钟区间。

## 5. 时区

| 项 | 内容 |
|---|---|
| 时区边界 | IANA tzdata（npm `tz-lookup@6.1.25` 的离线压缩数据，73 KB） |
| 偏移与夏令时 | 浏览器内建 `Intl.DateTimeFormat`（随系统/浏览器 tzdata 更新） |
| 许可 | tzdata 公有领域；tz-lookup MIT |
| 落盘文件 | `vendor/tz-lookup.mjs`（原 UMD 文件末尾追加 `export default`） |

已知取舍：tzdata 把新疆划为 `Asia/Urumqi`（UTC+6），而当地官方统一使用北京时间（UTC+8）。
面板按 tzdata 显示并在卡片里附加说明，不静默改写为 UTC+8。

## 6. 界面上「更新日期」的含义

`data/sources.json` 的 `generated` 字段是**数据构建日期**，各条 `retrieved` 是**该数据源的原始取用日期**。
界面右下角显示的日期即 `generated`。重新执行 `node tools/build-data.mjs` 会刷新两者。

第三方数据的更新频率与上游一致（Natural Earth 按版本发布、DataV 随民政部区划调整、 GeoNames 每日、tzdata 每年数次），
本项目不做自动同步，避免数据在无人工核对的情况下漂移。
