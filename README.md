# ARTICULATE · MJCF Viewer

一个基于 [three.js](https://threejs.org/) 的浏览器端 **MJCF（MuJoCo XML）加载器 + 交互查看器**。它可以读取 MuJoCo 的 `.xml` 模型与配套网格，渲染机械臂、机器人，并提供关节调试、关键帧、结构检查与碰撞/线框叠加等工具。

界面是独立设计的暗色「工业仪器」风格，不复刻 urdf-loaders 的页面；功能上参考了 [urdf-loaders](https://gkjohnson.github.io/urdf-loaders/javascript/example/bundle/) 这类 URDF 预览器。示例模型为 MuJoCo Menagerie 的 **UFACTORY xArm7**（7 轴机械臂 + 夹爪，16 个 STL 网格）。

![ARTICULATE MJCF Viewer 预览](docs/preview.png)

## 功能

- **模型加载**
  - 内置 xArm7 预设；也可把 `.xml`、`.stl`、`.obj` 一起拖进页面，或通过「选择文件 / 选择文件夹」从本地载入（纯浏览器端解析，不上传）。
  - 自动识别主 XML；文件里出现多个候选 XML 时会弹出选择框。支持递归 `include`、`default` / `childclass` 属性继承。
  - 同时提供编程 API（`MJCFLoader.load(url)` 与 `loadFiles(files)`）。
- **渲染**：PBR 材质 + 环境光、ACES 色调映射、软阴影；自动适配模型的渐变地台/网格、坐标轴、Site 标记。
- **关节调试**：右侧滑杆实时驱动每个 hinge（度）/ slide（米）关节；支持单个关节复位、整机「零位」、`Home` 关键帧、演示动画（仅驱动有行程的 hinge/slide）、「忽略限位」开关。演示动画播放前会先在内存里预检一整条循环轨迹（地面 + 连杆自碰撞），自动缩小摆幅直到全程安全，因此从第一帧起就平滑且不穿模；找不到安全幅度的姿态会给出提示而不播放。
- **等式约束联动**：解析 MJCF `<equality>` 里的 `connect`（两点重合）与 `joint`（多项式关节耦合）约束，并数值求解，让闭链机构保持一致。xArm7 夹爪的两条 `connect` + 一条 `joint` 约束求解后，拖动或驱动六个夹爪关节中的任意一个，其余五个都会像四连杆机构一样跟着走（0 rad 张开、0.85 rad 夹紧），不会再出现手指脱节。滑杆、视口拖动、单关节复位、整机姿态与 `model.setJointValue()` 都会保持约束；受约束的夹爪关节不参与演示动画。
- **视口关节拖动**：点亮工具轨顶部的「关节拖动」按钮后，点击（或直接拖动）某个连杆即可选中它对应的 hinge / slide 关节——连杆、右侧关节滑杆行和 3D 拖动环会换成橙色并保持高亮，直到点击空白处、切换到其他关节或关闭该模式。按住已选中的连杆拖动即可驱动关节，数值带阻尼地顺滑跟随；拖动期间不会带动相机（关闭按钮后恢复平时的左键旋转视角）。
- **防穿模保护**（默认开启）：滑杆、演示动画与视口拖动会同时避开两种穿模——① 网格低于地面；② 连杆之间（如夹爪与大臂）相互穿透。后者用 three-mesh-bvh 对视觉网格做三角面级相交检测（跳过父子 body 与模型本身就存在的初始接触），BVH 按几何缓存复用。即将发生穿模时会拒绝这一步移动并提示；`零位` / `Home` / 单个关节复位等显式姿态操作始终允许，并会把地面自动贴合到新姿态的最低点。右栏底部开关可临时关闭（重新打开时会回到最近的安全姿态）。
- **可收起侧栏**：左侧模型栏与右侧检查栏分别在标题行右侧带收起按钮，收起后舞台自动变宽；在舞台左右边缘的窄把手上可重新展开（窄屏手机上默认堆叠，不显示收起控件）。
- **检查**：结构树视图（body / joint / geom 数量），点击 body 让相机聚焦到该连杆。
- **叠加层**：碰撞几何（半透明青色）、线框、网格、坐标轴、Site 标记，可自由组合。
- **视图**：`ISO` / `FRONT` / `TOP` 预设视角与一键适配（`F` 键）；`空格` 播放/暂停演示动画。
- **信息与诊断**：body / joint / mesh / 三角面统计；不支持的 MJCF 特性（如纹理、hfield、flex）会给出提示而不是静默失败。
- **响应式**：宽屏三栏、窄屏隐藏左栏、手机上下堆叠。

## 快速开始

要求 Node.js ≥ 20.19（或 ≥ 22.12，这是 Vite 7 的要求；开发时使用 v22.21）。依赖通过 npm 安装。

```bash
npm install
npm run dev        # 开发服务器，默认 http://localhost:5173
npm run build      # 生成 dist/
npm run preview    # 预览 dist/，http://127.0.0.1:4173
npm run test:e2e   # 端到端测试（需先启动 preview，且本机装有 Google Chrome）
npm run model:download  # 重新从 MuJoCo Menagerie 下载 xarm7 模型与网格
```

`vite.config.js` 使用相对 `base: './'`，因此构建产物 `dist/` 既可放在站点根目录，也可整体部署到任意子路径下（需要通过 HTTP 服务访问，`file://` 直接打开无法 fetch 模型）。

### 本地导入小贴士

- 在「选择文件」里多选 XML 和网格（或直接用「选择文件夹」选择整个模型目录），网格路径按 `compiler meshdir` 相对 XML 解析；带子目录的相对路径也可用。
- 只有几个同名文件时会按文件名兜底匹配，但推荐保留 MuJoCo 模型原始目录结构。
- 压缩包（zip）不会被直接解析，请先解压——上传 zip 时页面会提示。

### 操作速查

| 想做什么 | 怎么操作 |
| --- | --- |
| 旋转 / 平移 / 缩放视角 | 在空白处左键拖拽 / 右键拖拽 / 滚轮 |
| 用鼠标直接扳动关节 | 点工具轨最上方「关节拖动」按钮 → 点击或拖动一个连杆选中它（连杆、滑杆行和拖动环变为橙色并保持高亮）→ 按住拖动；松开后仍保持选中，点空白处取消 |
| 防止穿模 | 默认开启；若拖动或滑杆被拦下，说明这一步会让网格压到地面以下、或让两个连杆相互穿透，换个方向即可（打开「忽略关节限位」也不会绕过保护） |
| 关闭 / 重新打开防穿模 | 右栏底部「防穿模保护」开关；重新打开时会恢复到最近的安全姿态 |
| 让相机回到模型上 | `F` 键、工具条右侧的适配按钮，或切 ISO / FRONT / TOP 视角 |
| 暂时突破关节限位 | 打开「忽略关节限位」；此时滑杆范围放宽为 ±360°（hinge）/ ±0.5 m（slide） |
| 收起侧栏以腾出舞台 | 点左 / 右栏标题右上角的收起按钮；点舞台边缘的小把手再展开 |

## 部署到公司 GitLab Pages（内网在线站点：gitlab.goertek.com）

公司内网的 GitLab 也能用 GitLab Pages 托管这个纯静态站点。仓库已经带好 [`.gitlab-ci.yml`](.gitlab-ci.yml)：把代码推到 `main` 后会自动执行 `npm ci` → `npm run build`，然后把 `dist/` 作为 Pages 产物发布。不需要服务器、后端或数据库。

### 首次上线步骤

1. 登录 <https://gitlab.goertek.com/>，新建一个**空**项目（例如路径 `max.zhangh/vis_mujoco`，不要勾选带 README 初始化）。如果项目还没有，也可以直接按下面第 2 步推送试试——实例若开启了 “push to create” 会自动建项目；否则请先在网页上建好。
2. 本地加一个 `gitlab` 远端并推送（注意公司 GitLab 的 SSH 端口是 **2222**）：

   ```bash
   cd D:\Myworkspace\visual_website
   git remote add gitlab ssh://git@gitlab.goertek.com:2222/max.zhangh/vis_mujoco.git
   git push -u gitlab main
   ```

   这台机器上 `git@gitlab.goertek.com` 的 SSH key 已经配置好（`ssh -T -p 2222 git@gitlab.goertek.com` 会显示 `Welcome to GitLab, @max.zhangh!`）。换成自己的路径 / 用户名时把 URL 里的 `max.zhangh` 改掉即可。
3. 打开项目页面 → **Build → Pipelines**，看 `pages` 这个 job 是否变绿（它会跑 `npm ci`、`npm run build`，再发布 `public/`）。失败时点进 job 看日志。
4. 成功后到项目 **Deploy → Pages**，那里会显示站点的实际访问地址（自建 GitLab 的 Pages 域名由管理员配置，格式以页面上显示的为准）。

### 说明与注意

- 需要项目所在 GitLab 实例**启用了 GitLab Pages**，并且至少有一个可用的 GitLab Runner；如果 pipeline 一直 `pending`，多半是没有 runner；如果 `pages` job 成功但 Deploy → Pages 没有地址，则可能是实例没开 Pages（需要管理员开启）。
- 私有项目的 Pages 默认只对项目成员可见；想给同事直接打开，可在项目的 **Settings → General → Visibility** 调整项目可见性，或在 **Deploy → Pages** 里把访问级别放开（视实例版本/设置而定）。
- `.gitlab-ci.yml` 使用官方 `node:22-bookworm` 镜像；如果公司 Runner 拉不到 Docker Hub 镜像，换成内网镜像仓库里的 Node 22 镜像即可（改 `image:` 一行）。
- 其余与 GitHub Pages 一样：Vite 的 `base: './'` 让站点在项目子路径下可用；模型与网格文件来自仓库里的 `public/models/xarm7/`。

## 部署到 GitHub Pages（免费在线站点）

仓库已经带好 [`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml)：把代码推到 `main` 分支后，GitHub 会自动执行 `npm ci` → `npm run build`，并用官方 Pages Action 把 `dist/` 发布成一个静态站点。不需要服务器、后端或数据库——模型加载和解析全部在浏览器本地完成。

`vite.config.js` 里已经是 `base: './'`，路由全是相对路径，所以站点挂在 `https://<用户名>.github.io/<仓库名>/` 这样的子路径下也能直接用，**不需要改任何代码**。仓库未命名成 `<用户名>.github.io` 也没关系。

### 首次上线步骤

1. 在 GitHub 上新建一个**空**仓库（建议 Public；GitHub Free 的 Pages 只对公开仓库免费），不要勾选 README / .gitignore / License。
2. 给本地仓库加远端并推送：这个项目目录已经初始化好 git 仓库（`main` 分支）并完成了首次提交，只需要把 `<用户名>`、`<仓库名>` 换成你自己的：

   ```bash
   cd D:\Myworkspace\visual_website
   git remote add origin https://github.com/<用户名>/<仓库名>.git
   git push -u origin main
   ```

   如果是从别处拿到的源码（还没有 git 仓库），先补上 `git init -b main && git add . && git commit -m "ARTICULATE MJCF viewer"` 再执行上面的两行。

   `.gitignore` 已排除 `node_modules/`、`dist/`、`.scratch/`、`.npm-cache/`、`tests/output/`；会上传源码、`tests/`、`docs/` 和 `public/models/xarm7/`（16 个 STL，约 4.35 MB），这些模型文件是网站在线加载测试模型所必需的，**不要**排除 `public/`。
3. 工作流里的 `configure-pages` 带了 `enablement: true`，首次运行会尝试自动为仓库启用 Pages（构建类型：GitHub Actions）。如果 Actions 仍然在 **Configure Pages** 这一步报 `Get Pages site failed`，手动到 **Settings → Pages → Build and deployment** 把 **Source** 设为 **GitHub Actions**（不要选 “Deploy from a branch”），然后到 Actions 里点 **Re-run all jobs**。
4. 等 Actions 页面里 “Deploy to GitHub Pages” 这条工作流变绿（通常 1–2 分钟）。之后页面地址是：

   ```
   https://<用户名>.github.io/<仓库名>/
   ```

   以后每次 `git push` 到 `main`，或在 Actions 里手动点 **Run workflow**，都会自动重新构建和发布。

### 说明与注意

- 这是纯前端站点，**GitHub Pages 只负责托管静态文件**；页面上的“选择文件 / 选择文件夹 / 拖放导入”仍然可用，功能与本地 `npm run preview` 完全一样。
- 首次打开需要从 GitHub Pages 下载约 4.35 MB 的 xarm7 STL 网格，网络慢时加载会稍久，进度条会显示。
- 工作流在 `ubuntu-latest` 上用 Node 22 + `npm ci` 构建，依赖提交进仓库的 `package-lock.json` —— 不要删它。
- 仓库里不要提交 `node_modules/`、`dist/` 或 `.scratch/`，构建在云端完成；`.gitignore` 已经处理好了。
- 私有仓库要使用 Pages 需要 GitHub Pro / Team 等付费计划；公开仓库免费。
- 想要自定义域名：在 Settings → Pages → Custom domain 里填写即可，Vite 配置不用改（如改用根域，仍能用）。
- 本地也可以先自测一遍生产构建：`npm run build` 然后 `npm run preview`，打开 <http://127.0.0.1:4173/>。

## MJCF 支持范围

**已支持**

| 类别 | 内容 |
| --- | --- |
| 编译选项 | `compiler` 的 `angle`、`eulerseq`、`autolimits`、`meshdir` |
| 结构 | `worldbody` / `body`、`include`、`default` / `childclass`、`site` |
| 关节 | `hinge`、`slide`、`ball`、`free`（限位、`ref`、`axis`、`pos`） |
| 几何 | `sphere`、`capsule`、`cylinder`、`ellipsoid`、`box`、`plane`、`mesh`；`fromto`、`type`、`size`、`rgba`、`material`、`group`、`contype`/`conaffinity` |
| 网格 | `.stl`、`.obj`，`scale`，平滑法线（`smoothShading`） |
| 材质 | `rgba`、`roughness`、`metallic`、`reflectance`、`shininess` 等基本参数 |
| 关键帧 | `keyframe` 的 `qpos`（`Home` 姿势） |
| 等式约束 | `equality` 的 `connect`（`body1` / `body2` + `anchor`）与 `joint`（`joint1` / `joint2` + `polycoef`），用数值求解保持闭链一致 |
| 其它（只读） | `actuator`、`tendon` 只做最小解析（例如读取 `ctrlrange` 与关键帧 `ctrl`），**不做物理仿真** |

**不支持 / 降级处理**

- 这是**运动学查看器**，不运行 MuJoCo 物理：没有重力、摩擦、驱动器或接触力。`actuator` / `tendon` 不参与计算；`equality` 只用于几何一致性（`connect` / `joint` 的数值求解），不做动力学。「防穿模保护」是查看器自己的几何校验——地面看网格最低点，连杆之间看视觉网格（`group <= 2`）的 BVH 三角面相交并跳过父子 body；它不是 MuJoCo 的碰撞管线（不读取 `contype` / `conaffinity` / `<contact>`，碰撞几何 group 3 也不参与），只是"干净预览"用途的保守近似。打开「忽略关节限位」时滑杆不被原限位截断，但仍受防穿模保护约束。
- `equality` 不支持 `site1` / `site2` 形式的 `connect`，也不支持 `weld`、`distance`、`tendon` 等其它 equality 类型（会在诊断面板里给出提示并跳过）；`active="false"` 的约束按 MuJoCo 语义忽略。
- 纹理与天空盒：带 `texture` 的材质退化为纯色并给出诊断提示；`scene.xml` 里的天空盒/棋盘格等 `texture` 元素会被忽略（场景背景由查看器自带）。
- `<hfield>`、`<skin>`、`<flex>` 资产与 `<frame>`、`<attach>`、`<replicate>` 元素会被跳过并记录到诊断面板；其它未列出的 MJCF 元素会被忽略，不保证有提示。
- 网格不支持 `.msh`；`ball` / `free` 关节没有滑杆，只按 `qpos` 驱动（在结构树中可见）。

### MJCF 语义要点

- **角度**：XML 里的角度属性遵循 `compiler angle`（默认 `degree`），内部统一换算为弧度。`eulerseq` 中大写字母表示外旋（extrinsic）、小写表示内旋（intrinsic）。
- **关键帧 `qpos` 的单位**：按 MuJoCo 的语义，`<key qpos>` 使用内部状态单位——hinge 永远是**弧度**、slide 是米、free 关节是 位置 + 四元数 `w x y z`，**不随 `compiler angle="degree"` 转换**。因此模型写 `qpos` 时要填弧度值。
- **`joint.value`**：库内部单位，hinge 为弧度、slide 为米；滑杆显示和输入的是角度/米，仅 UI 层做换算。
- `range` / `fromto` / `euler` 等属性与 `qpos` 不同，它们会遵循 `compiler angle`。
- **等式约束**：`connect` 的 anchor 在零位（`qpos0`）参考位形下换算到两个 body 上，因此零位一定自洽；`joint` 按 MuJoCo 的多项式 `q1 = a0 + q2·(a1 + q2·(a2 + q2·(a3 + q2·a4)))`（`polycoef` 默认 `0 1 0 0 0`）求解。求解使用 Levenberg–Marquardt：被驱动的关节固定，其余受约束关节作为变量；收敛不了就回滚这一步并提示「关节受连杆约束限制」。底层 `joint.setValue()` 是单关节写入、不自动联动；需要联动请用 `model.setJointValue()` / `setJointValueDegrees()`（会求解约束）。

## 库 API 一览

```js
import { MJCFLoader } from './src/mjcf/index.js';

const loader = new MJCFLoader({
  smoothShading: true, // 默认把 STL/OBJ 焊接成平滑网格；false 则保留文件自带法线
  onProgress: ({ phase, loaded, total, label }) => console.log(phase, loaded, total, label),
});

const model = await loader.load('models/xarm7/xarm7.xml');   // 返回 MJCFModel（THREE.Group 子类）
// const model = await loader.loadFiles(fileList, { mainPath: 'xarm7/xarm7.xml' });

scene.add(model);
model.applyKeyframe('home');            // 应用关键帧；没有则保持零位；model.resetPose() 回零位
model.getJoint('joint1').setValueDegrees(45); // 内部单位用 setValue / getValue

model.setCollisionVisible(true);        // 碰撞体叠加
model.setWireframe(true);
const box = model.computeBounds();      // THREE.Box3，世界坐标下的当前姿态包围盒
const body = model.getBodyFrame('link7'); // 随关节运动的 body 坐标系（可挂载自定义对象）
const qpos = model.getPose();           // 扁平 qpos 数组
model.setPose(qpos);
model.dispose();                        // 释放 geometry / material
```

`src/mjcf/index.js` 导出：`MJCFLoader`、`MJCFModel`、`MJCFJoint`、`EqualitySolver`、`parseMJCF`、`MJCFParseError`、`rankMainFiles`、`pickMainFile`、`normalizeFileEntries`、`expandIncludes`、`UrlResolver`、`MapResolver`、`normalizePath`、`dirname`、`basename`、`joinPath`、`frameQuaternion`、`quatFromEuler`、`fromtoTransform`。

`MJCFModel` 主要字段：`joints`、`keyframes`、`stats`、`diagnostics`、`spec`、`modelName`、`equalitySolver`；主要方法：`getJoint`、`setJointValue`、`setJointValueDegrees`、`getPose`、`setPose`、`resetPose`、`getKeyframe`、`applyKeyframe`、`getBodyFrame`、`computeBounds`、`computeBodyBounds`、`setWireframe`、`setCollisionVisible`、`setSitesVisible`、`dispose`。`MJCFJoint` 提供 `value` / `valueDegrees`、`setValue`、`setValueDegrees`、`getQpos` / `setQpos`、`reset`。`equalitySolver` 为 `EqualitySolver` 实例，`active` 表示存在可求解的约束，`solve(fixedJoint)` 会保持 `fixedJoint` 并解出其余关节（不传则求最接近的一致姿态）。

## 目录结构

```
├─ public/models/xarm7/      示例模型（xarm7.xml、scene.xml、assets/*.stl、LICENSE）
├─ scripts/download-xarm7.mjs  从 MuJoCo Menagerie 下载示例模型
├─ src/
│  ├─ main.js                应用状态与 UI 逻辑（入口，Vite 直接使用）
│  ├─ style.css              界面样式（设计变量、三栏布局、响应式）
│  ├─ mjcf/                  可独立使用的 MJCF 加载库
│  │  ├─ parser.js           把 XML 解析为 spec（defaults、关节、几何、关键帧…）
│  │  ├─ loader.js           MJCFLoader：URL / 本地文件 → THREE 场景图
│  │  ├─ model.js            MJCFModel（Group 子类）与 MJCFJoint
│  │  ├─ equality.js         <equality> 约束（connect / joint）的 LM 数值求解
│  │  ├─ geometry.js         基本几何体、STL/OBJ 读取与平滑
│  │  ├─ materials.js        视觉 / 碰撞 / Site 材质
│  │  ├─ transform.js        欧拉角、四元数、fromto 等变换
│  │  ├─ xml.js              include 展开、URL / 内存文件解析、路径工具
│  │  └─ index.js            对外入口
│  └─ viewer/
│     ├─ Stage.js            渲染舞台：相机、灯光、网格、视角切换、fit
│     ├─ JointManipulator.js 视口关节拖动：悬停/选中高亮、旋转手柄、阻尼跟随拖动
│     └─ CollisionGuard.js   防穿模校验：地面 + 视觉网格 BVH 三角面自碰撞
├─ tests/
│  ├─ e2e.mjs                Playwright 端到端测试（101 项检查）
│  ├─ fixtures/              测试夹具（含 degree 编译器与 keyframe 的模型）
│  └─ output/                运行产物（截图、e2e-results.json）
├─ docs/preview.png          界面截图
├─ index.html                唯一页面（内联 SVG 图标、布局骨架）
├─ vite.config.js
└─ .gitignore
```

运行时调试入口：浏览器控制台里的 `window.__ARTICULATE__`（`getModel()`、`app`、`stage`、`manipulator`）。

## 测试

```bash
npm run preview          # 终端 A，保持运行（http://127.0.0.1:4173）
npm run test:e2e         # 终端 B
```

`tests/e2e.mjs` 默认通过 Playwright 启动本机 Chrome（`channel: 'chrome'`）。如要复用已有调试浏览器，可设置 `CDP_URL=http://127.0.0.1:9333` 和 `APP_URL`；若 Chrome 安装位置特殊，可通过 `CHROME_CHANNEL` 指定 Playwright 的 channel 名称。测试覆盖：预设加载与统计、关节滑杆/复位/零位/Home、演示动画、忽略限位、碰撞/线框/网格/坐标轴叠加、三个视角与适配、结构树聚焦、本地 XML 导入、多 XML 主文件对话框、zip 提示、xArm7 文件夹（16 STL）导入、左右侧栏收起与展开、地面防穿模（滑杆阻止/关闭守卫/重新开启恢复/动画全程不穿地、零位与 Home 重贴地面）、视口关节拖动（悬停高亮、拖动改值、相机不动）、**自碰撞防护**（用户截图姿态逐关节尝试时在 joint7 前被拦下、关守卫直接摆入该姿态确实检测到 3 对相交、重新开启后恢复安全姿态）、**安全演示动画**（轨迹预检 16ms 左右且还原姿态、连续采样全程不撞地不撞自身、无停滞帧、暂停后姿态安全）、**选中高亮与顺滑拖动**（点选后连杆着色/滑杆行/拖动环保持高亮、移开鼠标仍保留、拖动多帧小步一致、线框叠加不丢高亮、点空白取消选中）、**等式约束联动**（解析出 2 条 connect + 1 条 joint 约束、6 个夹爪关节由驱动关节或从动关节带动后全部等值、单指复位回到全零、`setJointValue` 联动、演示动画不驱动夹爪、视口拖动夹爪手指时六个关节仍保持一致）、控制台错误与失败请求检查。结果写入 `tests/output/e2e-results.json`，各阶段截图也保存在 `tests/output/`。

## 示例模型与许可

- `public/models/xarm7/` 来自 [MuJoCo Menagerie · ufactory_xarm7](https://github.com/google-deepmind/mujoco_menagerie/tree/main/ufactory_xarm7)，遵循 BSD-3-Clause，见同目录 `LICENSE`；模型素材版权归 UFACTORY 所有。
- [three.js](https://threejs.org/)（MIT）。
- [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh)（MIT）——防穿模保护使用的网格 BVH 相交检测。
- 字体 Space Grotesk、JetBrains Mono 通过 `@fontsource-variable/*` 本地打包，遵循 SIL Open Font License 1.1。
