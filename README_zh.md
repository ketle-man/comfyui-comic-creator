# ComfyUI Comic Creator

[English](README_en.md) | [日本語](README.md) | **中文**

一款运行在 ComfyUI 之上的漫画页面制作单页应用（SPA）。以"作品"（页面组）为单位管理页面，可从模板创建页面，在分格中放置图像、对话气泡、文字、图形和 3D 姿势，并可导出为 JPEG/PNG/WebP/SVG/PDF/EPUB 格式。内置基于图层的图像编辑器、字体管理、AI 图像生成（Nanobanana）以及脚本管理，力求用单个节点完成漫画创作的整个流程。

![ComfyUI Comic Creator](docs/1_top.png)

## 主要功能

<details>
<summary><strong>页面/作品管理</strong></summary>

- **作品（页面组）管理** — 页面以带有宽高信息的"作品"为单位分组管理，插入模板时会自动缩放到作品尺寸
- **模板功能** — 通过导入 SVG 或使用向导（画线分割页面）创建并注册分格模板。SVG 导入不限制绘图软件：Inkscape、Illustrator、Affinity Designer、CorelDraw 等主流工具的输出格式（`rect`/`path`/`polygon`/`polyline`/`circle`/`ellipse`，包含嵌套分组与 transform）均可直接读取，只需可视化地画出分格线并保存即可。会根据 SVG 的 `width` 属性（带单位的实际尺寸）自动判断是否需要缩放校正以使分格边框宽度与其他模板保持一致，如需要会弹出确认对话框供你查看并调整倍率（校正为内部坐标缩放"1用户单位=0.01mm"）。将模板加入模板分组后，会在排版标签的素材面板「模板」标签中以可折叠的分组标题显示，模板数量增多时也能更容易地找到目标模板。开启向导中的"设计"复选框后，可创建页面外及分格间都不留空白/边框的**设计模板**（适用于传单制作等用途）——边框宽度会被强制设为0，将模板放置到页面后，分格边界线的粗细仍可通过排版标签的"分格边框宽度"独立调整。页面标签"模板"子标签中、分组筛选下拉菜单右侧的**"作为页面插入"**按钮，同样可以将选中的模板作为新页面插入到当前打开的作品中（与从排版标签素材面板"模板"插入的处理相同） 首次启动时会自动注册两个基本模板（A4竖版/A4横版，各3格），并可通过"快速"按钮用选中的模板立即创建1页（分格线宽可在排版标签页中修改）。
- **输出** — 导出为 JPEG/PNG/WebP/SVG/PSD/PDF/EPUB 格式（PSD 会将画面、对话框、文字分为不同图层），支持多页面批量导出与自动编号文件名。相关库（jsPDF/JSZip）已随应用打包，所有格式在离线环境中也可导出
- **SVG输出（在外部软件中重新编辑）** — 不经栅格化直接以矢量形式导出，文字保留为真正的 `<text>` 元素，对话气泡形状保持为矢量路径，所用字体以Base64自包含嵌入。经实测确认，在Inkscape、Affinity Designer/Publisher中几乎可以直接重新编辑。Adobe Illustrator会导致图像链接失效（需逐一重新指定），不适合实际的重新编辑；CorelDraw读取时会卡死，不支持
- **通过分辨率自动计算输出尺寸** — "分辨率"下拉框（72〜600dpi）根据作品尺寸（mm）自动计算输出像素值（也可手动输入）。PDF 按所选 dpi 换算，保持物理纸张尺寸（A4 等）
- **输出元数据** — 将标题・作者・主题・关键词嵌入所有格式（PDF=文档属性 / EPUB=Dublin Core / PNG=iTXt / JPEG・WebP=XMP）。分辨率（dpi）也会始终嵌入（PNG=pHYs / JPEG=JFIF density / WebP=EXIF），使三种格式显示的dpi保持一致
- **输出前检查** — 针对所有要输出的页面，列出没有图片的分格、没有文字的对话气泡、超出范围的文字、脚本中有而页面上没有的台词，以及未填写的标题和作者。点击一行即可在排版标签页中打开对应位置。仅作提示，不会阻止输出
- **一键备份／恢复** — 在设置标签页的"备份与恢复"中，将所有作品・页面・模板・回收站・设置（含 Auto 的作品与 AI 设置、各联动设置）保存为一个 zip 文件，可随时恢复（合并方式：同名覆盖）

</details>

<details>
<summary><strong>排版标签</strong></summary>

- **界面布局** — 页面・分格的选择与操作按钮（删除页面・分格边框宽度・删除・撤销・插入图像・在Image标签中编辑・移到中央・Generate・保存・关闭作品）集中在预览上方的一行中（鼠标悬停在图标上可显示名称）。左侧素材面板可通过右上角的按钮收起，让预览区域更宽。右侧面板可在「图层｜属性」标签间切换，在**属性**标签中可直接编辑选中的文字・对话气泡的内容（输入会立即反映到画布上，无需关闭弹窗确认）
- **图像放置** — 拖放图像到分格或叠加层中（拖放到叠加层：可先在图层面板选中"叠加层"再拖放，或直接拖放到叠加层中已有的内容上）。通过手柄调整大小（默认锁定纵横比，按住 Alt 拖动可解除锁定自由变形）和旋转。顶部的 **✕（删除）** 按钮不仅限于图像，还可删除当前选中的任意对象（对话气泡、文字、图形、分组），效果与Delete/Backspace键相同
- **子画格** — 在分格中拖动添加矩形或圆形的子画格，作为嵌套的图像插入目标（例如插入一个小画面）。可通过手柄移动、调整大小、旋转，超出父画格的部分会像普通对象一样自动被裁剪。每个子画格可单独设置边框粗细。图层面板中的「移动子画格」复选框可切换：点击子画格内部时优先选中子画格本身，而不是其中的对象。图层面板下方的复制・移动按钮同样可作用于子画格本身，支持将其复制/移动（更换父画格）到其他分格或叠加层
- **分格分割** — 在"分割"子标签中开启分格分割，在预览上拖动即可沿任意角度的直线将该分格一分为二。分格间距会根据页面上现有分格自动检测。完全落入新分格内的对象会随之移动；已锁定的分格和子画格无法分割
- **分格变形・删除** — 在"变形"子标签中破坏性地改变选中分格的形状（忽略分格间距和外侧边距）：拖动顶点、删除顶点（四边形→三角形，三角形不可）、拖动边进行平行移动（保持方向，两端顶点沿相邻边延长线滑动）。"外周锁定"（默认开启）可保护整体布局外周上的顶点，已锁定的分格无法变形或删除。"网格"可显示参考线（可设置宽・高，不会保存或导出），"吸附"可让顶点吸附到网格交点、水平・垂直的边吸附到网格线。可通过图层面板分格行的 ✕ 按钮或"删除所选画格"删除分格（格内图像・气泡・子画格一并删除，支持 Undo）
- **对话气泡** — 在分格内放置椭圆、圆角矩形、思考、爆炸、云朵（蓬松/波浪）等形状的对话气泡，支持8点调整手柄。**无尾巴**复选框可将尾巴长度设为0并隐藏（取消勾选会恢复为之前的长度）。爆炸形状带有**内侧弧度**滑块，可在保持尖刺尖端锐利的同时让凹角和侧边变圆润。**内嵌文字**按钮（或双击）会打开右侧面板的**属性**标签，可为以上任意形状内嵌自动换行的文字并直接编辑（支持竖排、行距滑块、文字颜色、粗体、独立于文字对齐的上下/左右位置调整、Google/系统/分类字体选择，以及**换行宽度（50〜200%）・边距**的调整）。素材中的自定义SVG气泡放置后也可修改填充色・边框色 内嵌文字可通过拖动选中时显示的虚线框**左下角的三角形角标**自由移动位置（双击进入属性的正文栏）。内嵌文字换行时会进行日文禁则处理（、。！、右括号、小假名等不出现在行首，左括号不出现在行尾；……、——、！？不会被拆开）。
- **延长气泡** — 参考了 Comic Life 的"延长气泡"功能。**添加延长气泡**按钮可添加一个与选中气泡形状、颜色相同的气泡，并用连接颈将两者连接，从而把较长的台词拆分到多个气泡中显示。延长气泡可单独调整位置、大小、旋转角度，并可单独内嵌文字。移动基础气泡时延长气泡会一起平行移动（调整基础气泡的大小或旋转不影响延长气泡的位置），移动延长气泡时只有连接颈会伸缩。将尾巴从基础气泡拖向延长气泡方向，可使尾巴延伸到整个连接体的外周。即使气泡之间发生重叠，内部也不会出现多余线条，只显示整个连接体的外部轮廓线
- **文字** — 支持横排/竖排，Google Fonts / 系统字体，可设置填充、描边、勾边字、阴影、行距、上下对齐、文字对齐的样式弹窗。预览文字栏支持多行，"大小"下方的行距滑块，以及与对话气泡内嵌文字相同的按钮式上下对齐（上/中央/下）・文字对齐（左/中央/右）可用于调整确认（竖排时上下对齐＝列内纵向位置，文字对齐＝列群左右位置）。行距・上下对齐・文字对齐会实际应用于排版标签和Image标签两侧的文字。填充除纯色外还支持渐变、纹理（可指定X/Y位置）和无填充（排版/Image标签通用） 拖动边中点的蓝色手柄可将文字拉伸为纵长/横长，Shift+拖动可沿边剪切为平行四边形，"重置变形"可还原 角手柄固定对角，朝拖动方向放大/缩小。点击分格会放置临时文字并在属性的正文栏中选中，可直接编辑正文・大小・竖排・颜色・字体（不再使用输入弹窗，双击已有文字也会进入同一正文栏）。
- **形状绘制（绘制）** — 直接在SVG图层上绘制矩形、椭圆、直线、曲线、多边形、矢量曲线、锁链、绳索、My Curve。多边形：点击添加顶点，点击起点附近闭合；矢量曲线：点击添加节点，以平滑曲线（样条）连接，点击起点附近闭合为填充形状，或按Enter键确定为开放曲线。填充（矩形・椭圆・多边形・矢量曲线等）除纯色外还支持渐变、纹理（可指定X/Y位置偏移，会随形状的移动/缩放一起跟随）和无填充。图形转换为PNG时这些填充也会一并保留
- **绘画工具** — 与矢量图形绘制完全独立的光栅画笔功能。点击"添加绘画"会按所选分格/覆盖层/草稿层的尺寸创建图像，自动选中并开启绘制ON，可立即用画笔绘制（开启左侧的"背景色"复选框可改为创建指定颜色填充的不透明图像，避免发送到I2I时背景变黑）。画笔不仅可用于新添加的绘画对象，也可直接在当前选中的任意普通图像上绘制。支持画笔颜色、不透明度、大小（滑块），以及x5（5倍画笔大小）和橡皮擦的ON/OFF切换按钮（通过颜色明确显示状态）。**使用数位板时，画笔大小和不透明度会根据笔压自动变化**（鼠标操作时与以往一样保持固定）。绘画对象在图层面板中以🖌图标和"绘画"名称显示，与普通图像区分开。"统合选中图像"按钮可将图层面板中勾选的2个以上图像/绘画对象合成为一张PNG（保留叠放顺序和旋转），便于将多个图层合并后发送到I2I。可用于Image标签中绘制・编辑的草图，或制作I2I参考图像
- **蒙版工具** — 可为分格、覆盖层或单个对象（图像、对话气泡、文字、图形、分组）叠加多个蒙版图层并合成，分为"隐藏"和"显示"两种类型。涂抹时可调整画笔（涂抹/擦除）、大小、硬度，并可将隐藏区域以半透明红色预览。支持反转/清除/全部涂抹的批量操作，以及按图层临时启用/禁用。**使用数位板时，画笔大小会根据笔压自动变化**（鼠标操作时与以往一样保持固定）
- **3D姿势** — 在分格内放置 VRM/GLB/GLTF 模型并摆姿势后烘焙到图像中（放入 comfyui-vrm-pose-editor 的 `model/` 文件夹的模型会作为默认模型自动加载，若有多个则共用节点的 Default Model 设置，需 v0.21.0 及以上），支持可拖动的视线目标追踪、摇动骨骼（头发/裙子）物理效果，以及带可拖动风向标记的微风效果。工具栏的滑块可调整相机的**FOV（视场角，10～120°）・Near（近裁剪面，0.01～5）**。**🎛 Editor** 按钮用于打开"Light & Pose Editor"（始终从Pose标签开始，可在顶部切换💡Light/🕺pose/🖼 Image标签）：Pose标签包含形态键（列表开头有自动眨眼 Auto Blink 的开关与间隔滑块，适用于带 `blink` 表情的 VRM）、📚 Pose Library（从`poses/`文件夹的缩略图中选择.json/.vroidpose/.vrma姿势并立即应用；.vrma文件可在迷你播放器中预览，并通过"🔑 Load KEY"导入到关键帧时间线）以及关键帧时间线（切换Pose/Camera/Light/Wind/😑 Blink轨道，用播放条拖动到任意帧后点击"📸 Capture"即可将该帧的姿势直接确定到分格）；Light标签用于管理多个灯光（Sun/Point/Spot/Box/Ambient）、Ground/BG Wall以及预设的保存；Image标签可读取图片，点击"▶ Run SAM3D"推定人物姿势并应用到 VRM（使用 ComfyUI 本体的 SAM 3D Body 节点，需 ComfyUI 0.38 及以上，模型需自行放入 `models/detection/`）（通过 [comfyui-vrm-pose-editor](#可选依赖) 联动，Image标签与自动眨眼需 v0.21.0 及以上）。可在设置标签的“3D姿势编辑器”中**将 🎛 Editor 切换为 [VRM Pose Studio](https://github.com/ketle-man/ComfyUI-VRM-Pose-Studio)**：以所选分格的形状为边框（带分格名标签，输出尺寸固定为分格尺寸）在新标签页中打开 VPS，设置好姿势和相机后点击“📤 发送到CC分格”即可将图像插入该分格（从 CC 打开时背景透明、地面隐藏；分格尺寸不会保存到 VPS 项目）
- **3D文字** — 使用Three.js将包含日文在内的文字、或SVG文件的矢量路径立体挤出后烘焙到图像中（"文字""SVG"模式切换），支持TrueType Collection（.ttc，游黑体・Meiryo等Windows标准CJK字体常见格式）。材质可从标准（金属度・粗糙度）或卡通（兼容MToon的着色）中选择，并可**分别指定表面色与侧面色**（对几何体的正反面盖面与挤出侧面分别应用不同材质）。**⚙ 3D设置（3D Text Editor）**弹窗采用三栏布局：左侧为灯光／材质／相机标签切换面板，中央为直接嵌入弹窗的实时预览，右侧为常驻显示的文字面板（内容・字体・对齐・行距）。倒角的厚度・大小・分段数也可细致调整，若相对于形状过大会自动禁用并显示警告。缩放操作模式与增强抗锯齿与3D姿势的灯光编辑器共用设置（通过 [comfyui-vrm-pose-editor](#可选依赖) 联动）
- **分组功能与图层面板** — 对象分组、层叠顺序管理、显示切换、锁定，以及**通过 Delete / Backspace 键删除**。**Alt+点击**显示/隐藏图标，可将与点击对象相同种类（对话气泡／图像／文字／绘制图形）的对象，在整个页面范围内（所有分格・覆盖层・草稿图层，含分组内的子对象）一并切换显示/隐藏。右侧面板顶部的标签可切换到「属性」
- **素材登记** — 分组行的 📦 按钮可将分组注册为 SVG 素材（选择目标分组或新建文件夹→输入文件名→注册，会立即反映到素材面板）。图层面板上部的 **📦+** 按钮（位于↑↓按钮左侧）可用同样的方式登记未成组的独立项目（图像・对话气泡・文字・绘制图形）——通过复选框只选中**1个**（勾选2个以上时会提示只选择1个）。若所选的1个项目是图像，则不会用SVG分组包装，而是直接保存图像本身，避免插入到分格时生成多余的分组。登记完成后对应的复选框会自动取消勾选
- **草稿图层** — 位于覆盖层更前面、覆盖整个页面的草稿专用图层（仅支持图像）。只有在选中（编辑模式）时才能在预览中点击・拖动操作，其他时候点击会直接穿透到下方的覆盖层／分格／对象。不会包含在任何输出格式（JPEG/PNG/WebP/SVG/PDF/EPUB）中。Image标签的"草稿"按钮可创建与当前作品相同宽高比、72dpi换算尺寸的画布，通过"排版"按钮会自动以整页尺寸插入到该图层
- **Generate联动**（原I2I联动） — "Generate"按钮会打开一个弹窗，可在选中图像・整页・单个分格（通过提示词标签选择）三种对象间切换，就地执行基于Workflow Studio的I2I/T2I生成。提示词分为"全体"标签，以及与当前页面分格数相同的"分格N"标签，各自拥有独立的Positive/Negative。仅当对象为整页时会出现**batch**复选框：开启后会批量生成当前页面的所有分格（合并"全体"标签与各分格标签的提示词）并逐个替换分格图像；关闭时保持原有行为，将整页合成为一张图并始终以整页尺寸插入到覆盖层（用于草稿预览）。Run按钮旁的**T2I**复选框可切换为不使用输入图像、仅根据文字生成（开启时Denoise输入框会被隐藏）。I2I与T2I各自的默认工作流可在弹窗可折叠的"工作流设置"中独立配置（I2I设置与Image标签Select工具的I2I面板共用，通过 [ComfyUI-Workflow-Studio](#可选依赖) 联动）。**从Auto获取**按钮可将当前Auto标签中作业作品的故事全文反映到"全体"标签，并将所选脚本页面各分格的背景描写・演技指示反映到对应的"分格N"标签，均作为Positive提示词（会覆盖已有输入；分格仅按顺序对应；与Auto自动排版的转发功能无关，是独立功能）
- **PixiJS FX** — 在"图像"子标签中为选中图像应用粒子・滤镜效果。支持多个滤镜叠加与排序，组合可保存/读取/删除为预设（通过 [comfyUI-particle-pixijs](#可选依赖) 联动）
- **视频工具**（实验性功能） — 在"视频"子标签中可将MP4视频放置到分格中进行播放/暂停、调整音量/静音、从任意帧截取静止图像。可通过将MP4文件拖放到分格中放置视频，或在Workflow Studio的图库标签中通过"Send CC"发送（通过 [ComfyUI-Workflow-Studio](#可选依赖) 联动）。视频文件本身保存在ComfyUI服务器端（不会复制到浏览器数据库中），截取静止图像后原始视频对象保持不变，因此可以在其他分格中重复使用 ✥ 移动模式可暂停预览，直接拖动移动、调整视频对象大小。
- **漫画工具** — 「半调网点」（"转换图像"模式将选中图像转换为网点，"创建图案"模式仅生成分格/浮层尺寸的网点图案）、「漫画效果」（生成暗角、网点噪点、集中线（放射状／海胆闪／海胆（环）／线性 4 种）并作为分格尺寸的透明对象插入）、「背景图案」（生成条纹、圆点、格纹、日式传统纹样（麻叶纹／市松纹／七宝纹／鳞纹）或自定义SVG，作为分格尺寸的透明对象；可指定颜色、不透明度、尺寸、旋转角度，自定义SVG还可分别指定宽・高）三个弹窗。三者均可在选中图像／默认／白色之间切换预览背景，边确认效果边调整
- **插入文字（Insert）** — 文字子标签的 Insert 按钮会打开弹窗，可插入脚本标签页选中的单元格或 OCR 标签页检测到的文字。OCR 文字按各框的位置逐个放入覆盖层；字号可选"根据区域大小自动换算"或指定字号，书写方向可选自动／横排／竖排

</details>

<details>
<summary><strong>Image标签（基于图层的Canvas 2D编辑器）</strong></summary>

- **Select / Text / 3D Text / Draw / Shape / Fill / Mask / Blur / Filter / BG Remove / Upscale** 各工具（Select 工具支持通过扩展操作浮层显示并操作超出画布边界的对象的选择框和手柄，并在透明区域绘制真实棋盘格背景以明确画布边界；3D Text 与排版标签共用同一引擎和设置弹窗，通过 [comfyui-vrm-pose-editor](#可选依赖) 联动）
- **Select工具的裁剪／扩展画布** — <b>裁剪</b>可通过可拖动的裁剪范围浮层（8个手柄）或在属性面板中直接输入X/Y/宽/高数值指定裁剪范围后执行，会调整整个画布尺寸，并保持各图层内容不变、仅平移位置（可撤销）。其右侧的<b>扩展画布</b>按钮可在上/右/下/左四个方向分别以像素为单位添加边距（勾选"联动四边"可一次性统一设置四边），边距颜色可选择透明・白色・黑色（选择白色或黑色时会自动在最背面添加填充图层以反映到导出图像中）。两者均在属性面板中显示数值输入与执行/取消按钮
- **Select I2I** — 选中Select工具时会始终显示I2I面板，设置Positive/Negative提示词和Denoise后点击Run即可就地执行Workflow Studio联动的I2I生成。可切换目标为"All"（合成所有图层）或"Layer"（仅选中图层），结果会作为继承原图层位置・尺寸・旋转的新图层添加（通过 [ComfyUI-Workflow-Studio](#可选依赖) 联动）
- **创建草稿画布** — "草稿"按钮（New 右侧）无需输入尺寸对话框，直接创建与当前作品相同宽高比、72dpi换算尺寸的画布（用于粗略草图）。"排版"按钮会以整页尺寸插入到排版标签的草稿图层
- **PSD (Photoshop) 支持** — "Open PSD"按钮可连同图层结构一起读取PSD文件（各图层的不透明度・混合模式・显示/隐藏状态也会一并还原，不会与现有内容合并，始终作为新文档打开）。"PSD"保存按钮可在保持图层结构的同时导出为PSD文件（由于PSD无法将调整图层表示为独立图层，导出前会将其效果烘焙到紧邻其下方的可见图层中）
- **操作栏：Save / Send to** — 整理为 Save 系（PNG / PSD / Project / Gallery）与 Send to 系（Eagle / wsI2I / LI Node / 排版）。**wsI2I** 是原来的"发送到I2I"（发送到 Workflow Studio 的 Generate UI Image 输入插槽）；**LI Node** 是新功能，将合成结果直接发送到 ComfyUI 画布上当前选中节点（如 Load Image）的 image 控件（仅在通过 ComfyUI 的"CC"按钮打开时可用，与 [ComfyUI-Workflow-Studio](#可选依赖) 的"Send to Workflow"使用相同机制）
- **Draw工具的调色板** — 可切换颜色1/颜色2，提供20种基本色和20个自定义颜色位。基本色和自定义颜色均可登记和编辑，并保存在浏览器中。**快捷键**（使用Draw时）：`D` Draw / `E` Erase / `X` 切换颜色1/2 / `[` `]` 笔刷大小 / `B` 笔刷选择
- **Draw工具的滴管** — 通过取色器旁的按钮直接从画布拾取颜色作为笔刷颜色。**使用数位板时，画笔大小和不透明度会根据笔压自动变化**（鼠标操作时与以往一样保持固定）
- **Shape工具的Same Layer模式** — 每次绘制图形时叠加到同一图层，而不是新建图层。矩形・椭圆的填充除纯色外还支持渐变和纹理（可指定X/Y位置）
- **Fill工具** — 单色填充，或线性/放射状渐变填充（颜色渐变条与方向面板）
- **Mask工具** — Paint/Color/Alpha/Text/Vector/Shape各子工具，也支持SAM3分割和ABR笔刷。在SAM3栏切换为 **WeVisOne-VL** 后，可用保留头发等边缘的软蒙版抠图（试用）（工具构成参考了 [comfyui-mask-editor-one](#致谢) 实现）。Paint子工具的画笔大小**会根据数位板笔压自动变化**（鼠标操作时与以往一样保持固定）。安装 Workflow Studio 后子工具栏会新增 **Inpaint** 按钮，可通过遮罩+提示词进行生成式AI局部重绘（通过 [ComfyUI-Workflow-Studio](#可选依赖) 联动）
- **轮廓提取（Mask > Vector）** — 从图像或蒙版图层提取贝塞尔路径轮廓，编辑节点后可填充到蒙版、抠图到新图层或导出（轮廓线／抠图／黑白蒙版 SVG，抠图／黑白蒙版 PNG）。移植自 [comfyui-mask-editor-one](#致谢) v0.1.15 的轮廓提取
- **矢量图层（Vector 工具）** — 以 SVG 形式保存的图层。可打开 SVG、从图像转换（需要 ComfyUI 的 Unlimited-SVG 节点和权重），或由轮廓提取生成。支持部件的移动・缩放・旋转・改色、节点编辑、编组、按部件拆分图层及重新合并（矢量组）、保存 SVG
- **Outpaint（Workflow Studio联动）** — 通过Mask工具中Inpaint右侧的**Outpaint**按钮使用（无需提前创建蒙版图层）。设置上/右/下/左边距（可联动指定）、边距填充方式（扩展像素／透明／白色／黑色）、Positive/Negative提示词、Grow Mask By、Denoise后点击Run，即可一次性完成：①合成按边距扩展后的底图 → ②自动生成蒙版（白色=待生成的边距、黑色=需保留的原图）→ ③发送至Workflow Studio执行生成，成功后画布会实际扩大并将结果作为新图层添加。由于扩散模型的VAE编码/解码往返在图像尺寸不是64px倍数时会切除若干像素（导致结果出现透明缝隙），发送前会自动将实际扩展的边距调整为64px的倍数。默认工作流可在设置标签的"Outpaint设置"中独立于Inpaint设置指定
- **PixiJS FX** — 通过工具栏按钮为当前图层应用粒子・滤镜效果。支持多个滤镜叠加与排序，组合可保存/读取/删除为预设（通过 [comfyUI-particle-pixijs](#可选依赖) 联动）
- **图层面板** — 添加、复制、删除、调整层叠顺序、不透明度，以及12种调整图层（明度、对比度、饱和度等）。多选后点击"统合"可仅合并选中的图层（合并多个遮罩图层时，结果仍保持为遮罩图层）。工具栏第二行的「📁 分组」按钮可将多选的图层归入可折叠的分组文件夹（支持批量显示/隐藏切换与取消分组，可撤销）
- **项目保存** — 完整保存图层构成，随时可恢复继续编辑。保存位置为素材面板的"I"标签，**排版标签和Image标签均可浏览该列表**。在Image标签中选择项目并点击"Open"可恢复继续编辑；在排版标签中点击同一个"Open"，则会将保存时的缩略图作为普通图像插入到当前选中的分格中
- **文字工具的 Insert** — 将脚本标签页选中的单元格或 OCR 标签页检测到的文字作为文字图层插入（OCR 文字按框的位置逐个放置并归入"OCR"组；大小和书写方向的选项与排版标签页相同）

</details>

<details>
<summary><strong>字体管理</strong></summary>

- Google Fonts、系统字体预览，分类管理
- 创建并保存汇总填充・描边・勾边字・阴影・行距・上下对齐・文字对齐（与对话气泡内嵌文字相同的按钮形式，实际应用于排版/Image标签两侧的文字）的"样式"，以及字体+尺寸+样式的"预设"，可从排版/Image标签立即调用
- "设为默认字体"按钮，可将选中的字体直接设为Auto标签"自动排版"子标签的默认字体（自动保存）

</details>

<details>
<summary><strong>Nanobanana+（AI图像生成）</strong></summary>

- 使用 Gemini API 生成图像（正向/负向提示词、模型、分辨率）。可选模型：`gemini-3.1-flash-lite-image` / `gemini-3.1-flash-image` / `gemini-3-pro-image` / `gemini-nano-banana-2.1` / `gemini-nano-banana-3`
- **Nano Banana 3（`gemini-nano-banana-3`）** — Google 于 2026 年 12 月发布的最新模型（仅限 Gemini API 付费层级）。输出分辨率可选 **8K**（仅 Nano Banana 3，每张约 $0.34，生成前会确认），并可选择“思考级别”（模型默认 MEDIUM / MINIMAL / HIGH）。1K～4K 的费用与 `gemini-nano-banana-2.1` 相同。在半自动漫画、Auto 标签和 MCP 中也可选择该模型。由于 ComfyUI 尚无对应节点，原生方式不支持
  - **功能**（仅 NB3）：**透明背景**（带透明通道的 PNG，配合 I2I 图像和“只抠出……”可抠图）／**图层分离**（将背景、人物和物体分成各自的透明 PNG，点击“在 Image 标签中作为图层打开”可叠加打开，原始 SVG 也会保存）／**以 SVG（矢量）生成**（以矢量文字和线条的 SVG 生成标志、拟声词等，可按矢量插入分格或保存为文件；同时返回用于确认的 PNG；取消组合后按部件拆分）／**放大**（将 I2I 图像放大到 2K/4K/8K）／**蒙版编辑**（点击“涂抹蒙版”在 I2I 的第 1 张图像上涂抹区域，仅按提示词重绘该区域；区域之外可保留原图；第 2 张起作为参考图像。也可以用 Image 标签 Mask 工具的“Nanobanana+”按钮直接发送合成图像和蒙版。MCP 的 `nanobanana_generate` 也可通过 `mask` 指定）
- 输出分辨率可指定为 1K（默认）/2K/4K（仅部分模型支持），I2I 最多可添加 14 张参考图像
- 生成的图像会自动保存到 ComfyUI 本体的 `output/cc_nanobanana` 文件夹
- 生成历史会记录到JSON Lines格式的文件（`output/cc_nanobanana/history.jsonl`，1行1条JSON：日期时间・模型・分辨率・提示词等），可通过自动记录复选框或针对单次结果的手动按钮记录（编辑・删除请直接打开该文件）
- **本地模式（Nanobanana+）** — 标签名改为“Nanobanana+”。通过顶部单选按钮切换“Nanobanana / 本地”；在本地模式下，可通过⚙按钮将Workflow Studio中已保存的工作流（Flux.3 Image Klein、Qwen Image 2.1等图像编辑类）连同显示名注册多个并用于生成。I2I参考图像依次分配给LoadImage节点（对于像Qwen Image 2.1这样最多有10个图像输入的工作流，LoadImage节点会根据拖入的图像张数自动增减）。图像尺寸・Steps・CFG・采样器・调度器・Denoise・种子（随机/固定/每次+1）为通用基本设置。生成设置与I2I输入合并在同一画面（左=提示词+基本设置，右=Image-to-Image）
- **生成方式选择** — 在设置标签的“Nanobanana 设置”（或Nanobanana标签）中选择“ComfyUI原生节点（Comfy积分）”后，该设置同样适用于Nanobanana标签、半自动漫画和Auto标签（图像生成引擎为Gemini时）。可通过ComfyUI的 `/prompt` 运行ComfyUI自带的Nano Banana 2.1节点（Gemini Nano Banana 2.1 / Nano Banana 2 / Nano Banana 2 Lite），可与直接调用Gemini API的方式并用。图片会作为嵌入了提示词和设置的PNG保存到 `output/cc_nanobanana_native/`，因此无需记录历史（也可在Workflow Studio的元数据标签/图库中查看）。认证使用 `.env` 中的 `COMFY_API_KEY`，费用按Comfy积分计算。原生方式不支持Nano Banana Pro（`gemini-3-pro-image`）和Nano Banana 3

</details>

<details>
<summary><strong>MOSS-Image（本地图像生成・布局指定）</strong></summary>

- 在专用标签页中本地使用 ComfyUI 原生支持的 MOSS-Image（OpenMOSS，5B DiT，Apache-2.0）生成图像（无需 Comfy 积分或外部 API 密钥）。擅长渲染包括日文在内的文字
- 三栏结构: 左侧为**布局编辑器**，中间为设置（顶部标签: 提示词 / JSON / 模型・采样器，"生成对象"可折叠），右侧为生成与结果
- **布局编辑器** — 在画布上拖动放置物体（绿）、分格（黄）、角色（粉）、文字（青）的框（bbox）。拖动框的边缘、编号或选中框的内部可移动，拖动角可缩放。在未选中的框上也可拖动绘制新框（Shift+拖动始终绘制）
- **文字框** — 绘制后直接在框内输入（Escape / Ctrl+Enter 确定，快速连续点击两次可再次编辑）。可指定字号（px）和**横排/竖排**，输入的文字大小即为框（bbox）大小（近似）。竖排将换行视为列（从右到左）
- "导入当前页面的分格"可将布局标签页的分格框作为物体框导入（画布自动调整为页面宽高比，约 2MP；勾选后可改以 `panel` 标签导入）
- **导入气泡和台词** — 通过"导入气泡和台词"，将带台词的气泡一次性导入为文字框（框为气泡轮廓，沿用书写方向、字号和形状；再次导入只替换之前导入的框）。通过"同时导入没有气泡的文字"，也可将用文字工具放置的单独文字导入为文字框。文字为空的文字框不会被发送（以虚线显示）
- **生成模式** — 整页（铺满整页）/ 按分格（按各分格宽高比以约 1MP 生成并放入分格）/ 自由尺寸（仅生成）
- **种子** — 可选择随机（默认）/ 固定 / 每次生成+1。通过"上次种子"和"固定此种子"可复现满意的结果
- 发送的提示词（MOSS-Image 布局 JSON）可在"JSON"标签页查看，也可直接编辑后发送。支持预设（标准 50 步 / 轻量 25 步 / 快速 DMD 8 步・Turbo 4 步）、Skip Layer Guidance 和 LoRA
- **保存布局** — 在左侧的资源面板“L”（点击 ▶ 打开）中，可为编辑器的布局（框、画布尺寸和整体提示词）命名保存，并从缩略图列表中载入（保存在浏览器中，也包含在一键备份中）。打开期间会隐藏右侧的生成按钮列，让编辑器有更大的空间
- **用 AI 创建布局** — 从“杂志封面”这样的笼统指示，到“上方标题、3 段左右交替放置人脸和副标题、两侧竖排文字”这样的具体指示，AI 都能创建布局编辑器的框（物体・角色・文字）和整体提示词。AI 引擎可选 Gemini（默认 gemini-3.5-flash）或本地 LLM（连接使用 Auto 标签的设置）。输出会先修正（把超出的框移回画布、让文字框适应文字量）再载入
- **布局列表与分组管理** — 在页面标签的“布局”子标签中，像模板一样列出已保存的布局（在 MOSS-Image 中打开・重命名・删除・分组管理・按分组筛选）。资源“L”中按分组折叠显示
- "扩写提示词"会让文本编码器（LLM）先把简短想法改写为详细描述再生成（与官方模板相同的 enable_prompt_enhancer；使用布局时不生效）。布局中，"新建"删除全部，"清除导入"仅删除导入的框
- 生成的图像保存到 ComfyUI 本体的 `output/cc_moss` 文件夹
- **放置・联动按钮** — "布局覆盖层"（整页）／"放入分格"，以及"在Image标签页中打开"（将选中的图像作为新画布／新图层在 Image 标签页中打开）
- **禁用文字生成** — "生成"按钮下方的复选框，生成时（以及 JSON 标签页）不发送布局编辑器中的文字框，但不会删除它们

</details>

<details>
<summary><strong>OCR（从图像检测 bbox・文字，并联动 MOSS-Image）</strong></summary>

- 专用标签页，从图像（拖放、粘贴或选择文件）中检测文字（内容和位置）以及分镜・角色・气泡等的位置（bbox）。全部通过本地 Ollama 运行
- 文字由 OCR 模型（`maternion/LightOnOCR-3:4b`）读取；分镜・角色・脸部・物体・气泡・拟声词・旁白框由支持图像的通用 VLM（默认 `gemma4:e4b`）检测。检测的类别通过勾选选择。在"检测引擎"中选择 **WeVisOne-VL（ComfyUI）** 后，可更准确、更快地检测分镜・气泡・拟声词・脸部的框（试用，不生成说明）
- 检测到的框可在画布上拖动移动、拖角缩放、添加和删除；右侧列表中可编辑类别、文字和说明。可用"复制全文""复制 JSON"导出
- **MOSS-Image 联动** — 点击"作为布局发送"，将结果作为物体・分镜・角色・文字的 bbox 导入 MOSS-Image 布局。气泡等框内的文字会合并为一个文字框。发送前会清空 MOSS-Image 的布局编辑器（手绘的框也会被删除）
- 模型设置区可折叠（会记住展开/折叠状态）
- **整图识读（Chat TE）** — 对于竖排大标题很多的杂志封面等，用 ComfyUI 自定义节点 [Chat TE](https://github.com/ketle-man/comfyui-chat-te)（Qwen3-VL-8B）读取整张图像并替换 OCR 文字框中的文字（无法给出位置，因此只将文字与文字框匹配；在杂志封面・仅文字模式下自动开启）。在 4 张杂志封面上的实测中，比 LightOnOCR 读到更多的竖排文字。Chat TE 与 MOSS-Image 等图像生成模型同时载入显存时 ComfyUI 可能崩溃，因此在两者切换时会自动卸载 ComfyUI 中的模型
- **裁剪重新识别** — 将检测到的文字框从原图中裁剪出来，用另一个模型（默认为面向漫画的 PaddleOCR-VL，`ollama pull hf.co/LunarOilRig/PaddleOCR-VL-manga-GGUF:Q4_K_M`）重新读取文字，可提升竖排・装饰文字的精度。"…""!""?"会自动转为全角。也可只重新识别所选的框
- **读取表格** — 将图像中的表格读取为包含行、列和合并单元格的数据。文字取自 OCR 模型，结构取自 PaddleOCR-VL（`ollama pull hf.co/PaddlePaddle/PaddleOCR-VL-1.6-GGUF`），两者不一致的表格会标记“需确认”。可与原图并排修改，并在保留合并单元格和边框的情况下粘贴到 Excel（也可复制为 TSV、CSV 或 Markdown）
- **模式** — 设置栏最上方可折叠的“模式”可一次性切换各项设置：自动（推荐，实验性）/ 漫画页面 / 杂志封面・海报 / 仅文字 / 插画（无文字）/ 长页面（分块读取）/ 自定义。手动修改某项设置会自动切换为自定义
- **多选与批量移动** — Shift+点击框可添加/取消选择，并一起移动或删除（OCR 与 MOSS-Image 标签页）
- **选择模式・撤销删除** — 切换到"选择"后拖动不会绘制框，只能选择、移动和缩放（防止误绘）。通过删除或清除删掉的框，可用"撤销"按钮或 Ctrl+Z 恢复到原来的位置和层叠顺序（OCR 与 MOSS-Image 标签页）
- **放大显示（缩放）** — 图像显示在固定高度的显示区内，初始为完整显示全图的大小（100%）。可用 − / + 和"全图"按钮、Ctrl+滚轮（以光标为中心缩放）、中键拖动滚动以及 + / - / 0 键操作，放大后也能绘制、移动和缩放较小的框（OCR 与 MOSS-Image 标签页）
- **用决策模型判定（可选）** — 检测后将裁剪图交给支持图像的决策模型（推荐 `d3:4b`，需要 Ollama 0.40 以上），重新判定文字框类型（气泡・说明框・拟声词・文字），并剔除没有文字的 VLM 检测框
- **整体提示词** — 检测模型（VLM）用英文描述整幅图像，“作为布局发送”时替换 MOSS-Image 的整体提示词（使用布局时为 summary）（可选）
- **预处理与重试** — OCR 无结果或重复同一词语时，自动转为灰度重试一次。OCR 前和判定前也会执行设置标签页的“显存调整”

</details>

<details>
<summary><strong>Auto（AI漫画自动创作）</strong></summary>

- 根据主题和页数，用AI分两步自动创作**故事 → 脚本**，并可要求避免与已保存的过去作品结局相似（以创作后由人编辑完成为前提；与脚本标签页无关联，作为新作品独立管理）
- 脚本以页面→分格→台词的表格进行编辑（重要度・背景描写／演技指示・说话人・气泡类型）。AI输出格式有误时也会尽可能恢复（先尝试补全缺失的JSON闭合括号来修复，仍无法读取时再采用按行恢复的方式）
- AI引擎可选本地LLM（Ollama / LM Studio / Lemonade / Unsloth）或Gemini（API密钥与Nanobanana共用）。设置保存在本应用内（Unsloth使用`.env`中的`UNSLOTH_API_KEY`；若在Unsloth Desktop中开启Keyless API access则无需密钥）。创作故事・脚本时，会指示AI使用当前UI设置的语言（日本語/English/中文）撰写（实际是否遵从取决于所使用的模型）。"示例"按钮加载的主题・故事・脚本同样会使用当前UI设置的语言（已预先准备好三种语言的翻译）
- 使用 Gemini 4（gemini-4-hydrogen / neon / carbon / argon）时可选择**思考级别**（LOW～XHIGH，XHIGH 仅限 Hydrogen・Neon）。级别越低越快、越便宜（MOSS-Image 的“用 AI 创建布局”中也可选择）
- 在Chat中讨论并编辑故事和脚本（可通过"应用到故事""应用到脚本"应用回复，且可撤销），并提供Auto专用工具（故事转脚本・台词润色・整理故事・角色设定）——工具发送的请求文本与Chat的回复语言均遵循UI设置语言（日本語/English/中文）
- 在Chat内生成图像（用单选按钮选择本地（Workflow Studio）、Gemini或MOSS-Image，并由AI撰写图像提示词）。MOSS-Image 使用 MOSS-Image 标签页的模型设置；使用角色参考时，参考名字与分镜台词说话人一致的角色（可在自动布局的分镜属性中更改）。生成的图像保存到`output/cc_auto`
- **脚本 JSON 导入／导出** — 在脚本标签中使用「导入／粘贴／导出／复制 JSON」，无需 AI 即可导入外部准备的脚本或将其导出
- **自动排版子标签** — 根据脚本用重要度加权的递归二分割自动生成分格布局（均衡／非对称／斜接缝／竖排1列／横排1列，从右到左或从左到右的阅读顺序，与外侧边距相互独立的分格间距）。"生成"按钮每次点击都会生成不同的随机布局（非对称・斜接缝样式）。选中分格后可分配气泡・图像（图像可由AI撰写提示词后生成，也可从已生成的图像列表中选择）。点击"详细编辑"即可转发到排版标签（图像与气泡重叠时，气泡始终显示在图像上方）
- **批量生成图像** — 在自动布局中为「当前页／所有页／仅缺少图像的分格」批量生成图像并分配到分格。按分格的宽高比绘制，支持显示进度和取消。顶部的流程栏显示从故事到完成的进度
- **对话框大小自动调整** — 在自动排版的转发和脚本标签的"自动生成对话气泡"中，根据台词字数决定对话框和文字的大小并放进分格（以默认大小为上限，仅在放不下时缩小文字；喊叫稍大、旁白稍小；从阅读起点开始，在横排／竖排中选择文字更大的方式排列）。可在设置标签中开启/关闭（关闭时为以往的均匀排列）
- **AI聊天（💬）** — 在所有标签页右侧可用的面板，可让AI完成工作：生成图像、将图像和素材放入分格、添加或修改对话框、改写故事、创建脚本和页面等。还可用 MOSS-Image 根据脚本绘制带台词的完成页，并通过对话修改台词、重画分格、保存 PSD。支持本地LLM和Gemini。可能产生费用的生成和页面创建会先确认，更改可撤销。可以给AI看页面、分格、画布或图像文件并进行讨论；AI编写的SVG会直接显示，并可保存或放入分格。选择“技能”可让AI按既定步骤工作：从分镜到作画、台词校对、故事编辑、图像提示词专家、画面点评、通读审阅、SVG插画、四格漫画作家、台词翻译、CC使用指南。也可以自己创建技能（填写表单、与AI一起创建、导入 `.md` 或包含 `SKILL.md` 的 `.zip`）。AI设置现位于此面板的"⚙"中
- **决策模型联动** — 共享Workflow Studio的"决策模型"设置（Unsloth的Laya／Ollama 0.35+的tev1・nimble等），根据台词推断**对话框形状**（普通／思考／喊叫／旁白），根据分格上下文推断**分格重要度**（反映到自动排版的分格大小）。只改写概率达到阈值的项目。各项可单独开启/关闭，在创建脚本或从Chat应用后自动执行，也可用脚本标签的"用决策模型推断"按钮执行。需要与Workflow Studio用同一地址（host:port）打开
- **自动排版 × 页面标签模板联动** — 页面标签"模板"列表中的每个模板，都可通过顶部的**"发送到自动布局"**按钮（"作为页面插入"右侧）发送到自动排版（一次只能发送1个，重新发送会替换）。发送的模板会显示在自动排版的"模板"标签中，可从那里分配给当前显示的页面。反过来，自动排版的**"保存为模板"**按钮可将当前显示页面的分格布局保存为页面标签中的新模板（模板列表的浏览・管理统一在页面标签一侧进行）

</details>

<details>
<summary><strong>脚本标签</strong></summary>

- 以 作品名 → 大纲 → 剧情［页面 → 分镜（场景、图像提示词、要素、台词/说明等）］的层级结构管理脚本
- 可一键将分镜内容作为文字插入到排版标签中
- **媒体类型（漫画/半自动漫画/小说/剧本）** — 可按作品固定切换编辑界面的子标签基础架构。"漫画"与"半自动漫画"共用同一个分格编辑界面，但各作品数据相互独立（小说、剧本计划在后续版本中支持）
- **半自动漫画制作** — 通过"将此页流式填入版面"按钮，将排版标签中已应用模板的页面各分格与脚本的分格按分格编号顺序对应。"从排版获取"按钮可将本页的分格数与当前选中的排版标签页面的实际分格数对齐（若会删除已有数据的分格会显示确认对话框）。分格表中每行台词都有"对话气泡形状"下拉框（默认/普通/圆角矩形/思考/炸弹/云蓬松/云波浪），"自动生成对话气泡"按钮可基于该对应关系，在各分格中按各行指定的形状（默认为圆角矩形）自动生成填入台词的对话气泡（大小根据台词量自动调整，之后可用现有手动编辑功能调整）。"L"按钮提供基于Workflow Studio的提示词起草（Ollama/LM Studio）。"批量生成图像（T2I）"按钮会打开与"批量生成图像（I2I）"相同结构的专用弹窗（整体Positive/Negative与各分格提示词合并、可选择是否跳过提示词为空的分格、可指定T2I默认工作流），按分格宽高比批量生成图像（T2I）。"批量生成图像（I2I）"按钮会打开与排版标签I2I弹窗等效的专用弹窗（整体Positive/Negative与各分格提示词合并、可选择是否跳过提示词为空的分格），以各分格当前的图像为输入进行批量I2I生成。"批量生成图像（Nanobanana）"按钮改用Nanobanana（Gemini图像生成API）而非Workflow Studio，自动选择与各分格边界框长宽比最接近的Nanobanana分辨率预设并在插入时缩放（附带模型选择与"2K"开关，生成图像遵循Eagle自动保存设置）。Nanobanana标签也新增了相同的"2K"开关（对应Gemini API的ImageConfig.imageSize，仅部分模型支持）。由于Gemini图像生成API没有用于控制I2I变化程度的数值参数，原有的I2I强度滑块已从Nanobanana标签及半自动漫画弹窗中移除
- **Image Prompt Creator 联动** — 可从情节中的每个分格打开 [ComfyUI-Image-Prompt-Creator](https://github.com/ketle-man/ComfyUI-Image-Prompt-Creator)（独立节点包），通过图片选择人物、服装、姿势、镜头等来制作图像提示词。输出尺寸与分格的宽高比一致，也可将样图放入分格，作为“批量生成图像（I2I）”的底图
- **登场人物外观登记** — 在“要素”中用 Image Prompt Creator 登记登场人物的头发和服装后，在情节的各分格中点击名字即可加入（每格最多4人）。修改登记后，会同步到使用该人物的分格提示词（保留各分格单独更改的表情、服装、姿势以及手动修改的文字）

</details>

<details>
<summary><strong>外部联动</strong></summary>

- **Workflow Studio** — 嵌入式图库显示，I2I（图像↔工作流）双向传输
- **Eagle** — 自动或手动将生成/编辑的图像保存到 Eagle
- **G'MIC** — 与 G'MIC Qt GUI 联动的滤镜编辑
- **AI 智能体（MCP 服务器）** — 内置 MCP 服务器，让 Claude Code 等 AI 智能体可以使用 MOSS-Image・Nanobanana 生成并查看结果、创作故事和脚本、根据脚本计算分格模板与对话气泡布局、把 OCR 结果转换为 MOSS 布局等（在设置标签中启用，需要令牌）

</details>

<details>
<summary><strong>其他</strong></summary>

- **主题与标签页排列** — 可在设置标签页中选择界面配色（标准深色，以及与 Workflow Studio 相同的 13 种主题，也可单独更改背景、文字、主色等），并设置上方标签页的显示/隐藏与顺序。设置保存在浏览器中，也包含在备份里（不会改变页面画面和导出的颜色）
- **多语言界面（i18n）** — 在设置标签中切换日语・英语・中文（帮助标签的全部内容也支持三种语言）
- **帮助标签** — 覆盖所有功能的可搜索应用内参考文档

</details>

## 安装

### 手动安装

将此文件夹放置在 ComfyUI 的 `custom_nodes/` 目录下：

```
ComfyUI/
└── custom_nodes/
    └── comfyui-comic-creator/
        ├── __init__.py
        ├── py/
        ├── templates/
        ├── static/
        ├── web/
        └── assets/
```

基础功能不需要任何额外的 Python 依赖包（`aiohttp` / `Pillow` 已随 ComfyUI 本体自带）。仅 Image 标签的 PSD (Photoshop) 支持使用了 `psd-tools`，已记录在 `requirements.txt` 中，通过 ComfyUI Manager 等方式安装时会自动引入（未安装也不影响其他功能）。

重启 ComfyUI 后，顶部工具栏会出现 **CC** 按钮，点击即可在新标签页中打开 Comic Creator（`/ccc`）。

<img src="docs/10_cc_topbar.png" width="400" alt="ComfyUI 顶部工具栏的 CC 按钮">

### ComfyUI Manager

可通过 ComfyUI Manager 的"Install via Git URL"输入以下地址安装：

```
https://github.com/ketle-man/comfyui-comic-creator
```

### Comfy Registry 显示“Flagged”时

在 Comfy Registry 的审核中，本节点的某些版本可能会显示为“Flagged”（需确认）或“Pending”（等待审核）。具体由哪个检测项目决定并未公开，但自动检查的检测项目之一是启动外部程序的代码。相关代码有以下两处（均在 `py/ccc.py` 中）。

| 启动的程序 | 使用场景 | 限制 |
|---|---|---|
| G'MIC Qt（`gmic_qt.exe`） | 使用 G'MIC 滤镜编辑时 | 默认未设置，不会启动。只能设置 G'MIC Qt 的可执行文件。只有在运行 ComfyUI 的电脑上、通过 `localhost` 打开的页面中才能更改路径 |
| `nvidia-smi` | 图像生成前等需要查看空闲显存时 | 仅以固定参数读取空闲容量 |

- 自动检查还会报告读取环境变量（如 `.env` 中的 API 密钥）、网络通信（如图像生成 API）以及内置的第三方库。
- 服务器只连接 localhost 上本地服务（Ollama、LM Studio、Unsloth、Eagle）的标准端口（11434、1234、8888、41595）。如需使用其他端口，请在此文件夹根目录的 `.env` 中添加 `CCC_LOCAL_SERVICE_PORTS=1235`（多个端口用逗号分隔），然后重启 ComfyUI。如果更改了 Unsloth 的端口，请设置 `UNSLOTH_BASE_URL=http://localhost:9000`（`UNSLOTH_API_KEY` 只会发送到该端口）。
- 如果通过电脑名称或自有域名打开 ComfyUI（例如 `http://mypc.local:8188`），请在 `.env` 中添加 `CCC_MCP_ALLOWED_HOSTS=mypc.local`（多个用逗号分隔），然后重启 ComfyUI。添加之前无法保存、生成，也无法显示素材和已保存的图像。通过 `localhost` 或 IP 地址打开时无需设置。
- v1.93.2 及更早版本在读取经过篡改的备份等文件时可能会执行其中的脚本，请使用 **v1.93.5 或更高版本**。
- 如果无法从 Registry 或 ComfyUI Manager 安装，请使用上面的“手动安装”或“Install via Git URL”。全部源代码均可在本仓库中查看。

## 可选设置

### 使用 Nanobanana（Gemini API）

在此文件夹根目录下创建 `.env` 文件，填写 Gemini API 密钥：

```
NANOBANANA_API_KEY=你的API密钥
```

保存后需要重启 ComfyUI。

### 通过ComfyUI原生节点使用Nanobanana

请在此文件夹根目录的 `.env` 文件中追加在 [platform.comfy.org](https://platform.comfy.org) 获取的Comfy API密钥（与Gemini API密钥不同，费用按Comfy积分计算）。

```
COMFY_API_KEY=你的Comfy API密钥
```

设置后需要重启ComfyUI，然后在Nanobanana标签的“生成方式”中选择“ComfyUI原生节点”即可使用。

### 使用 MOSS-Image

ComfyUI 本体需要支持 MOSS-Image（请将 ComfyUI 更新到最新版）。请将以下模型放入 ComfyUI 的对应文件夹（权重可在 [Comfy-Org/MOSS-Image](https://huggingface.co/Comfy-Org/MOSS-Image) 等处获取）。

- 扩散模型: `diffusion_models/` 中的 MOSS-Image Base 或 SFT
- 文本编码器: `text_encoders/` 中的 Qwen3.5-9B（`qwen3.5_9b_*.safetensors`）
- VAE: `vae/` 中的 `flux2-vae.safetensors`
- LoRA（可选）: 用于快速生成的 DMD 8 步 / Turbo 4 步

MOSS-Image 标签页顶部的状态显示"可用"即准备完毕。更新 `py/ccc.py` 后需要重启 ComfyUI。

#### 使用角色参考（SnapRef Moss）

MOSS-Image 标签页的“角色参考”可以根据角色的参考图（最多4张）绘制同一角色（无需训练 LoRA）。需要第三方适配器 [SnapRef Moss](https://huggingface.co/0ppxnhximxr/SnapRef-Moss-v4)（Apache-2.0）。

1. 把仓库中的文件夹 `comfyui/ComfyUI-SnapRef-Moss` 复制到 ComfyUI 的 `custom_nodes/`
2. 把权重 `snapref_moss_v4_fp8.safetensors`（740MB；2.9GB 的 `snapref_moss_v4.safetensors` 画面几乎相同）放到 `models/snapref_moss/`。以前的 PRE1 权重也可使用
3. 重启 ComfyUI（自动去除背景需要在 ComfyUI 的 Python 中安装 `onnxruntime`）

要用“以黑白绘制”把参考图转换为线稿＋网点，还需要 [comfyui_controlnet_aux](https://github.com/Fannovel16/comfyui_controlnet_aux) 和 comfyui-mangascreen（没有则转为灰度）。使用 v4 权重时，一次生成最多可同时参考4个角色，也可以只借用另一张图的画风（使用 PRE1 权重时只有一个角色能按参考绘制）。SnapRef v1〜v3 是 Anima 用的，不能用于 MOSS-Image。要在一页中出现多个角色，可在分镜单位模式下为每个分镜选择角色。在管理画面中点击“示例”，可以添加带参考图的 Auto 标签页示例登场人物（小八、阿三）。

### 使用 OCR 标签页

请在 [Ollama](https://ollama.com/) 中准备 OCR 模型（`ollama pull maternion/LightOnOCR-3:4b`）。若还需检测分镜・角色・气泡等，请同时准备支持图像的通用 VLM（例如 `ollama pull gemma4:e4b`）。若使用 WeVisOne-VL，请在 ComfyUI 中安装自定义节点 [ComfyUI-WeVisOne-VL](https://huggingface.co/paralaif/ComfyUI-WeVisOne-VL) 和权重 `wevisone_vl_4b_*.safetensors`（`models/text_encoders`）。OCR 标签页顶部的状态显示"可用"即准备完毕。

### 使用 G'MIC

在设置标签的"G'MIC设置"中指定 G'MIC Qt 可执行文件（`gmic_qt.exe`）的完整路径。保存后立即生效，无需重启 ComfyUI。

### 使用 Eagle 联动

在设置标签的"Eagle设置"中确认/修改 Eagle 的 API URL（默认：`http://localhost:41595`）。需要保持 Eagle 应用处于运行状态。

### Ollama 与图像生成争用显存时

在设置标签的"显存调整（Ollama）"中，可以在通过 Workflow Studio 生成图像（T2I・I2I・Inpaint・Outpaint）之前卸载 Ollama 的模型。可选择"仅在空闲显存低于目标时卸载所需的部分"（从显存占用大的模型开始逐个卸载，直到达到目标空闲 GB）或"每次全部卸载"。空闲显存以 `nvidia-smi` 的实测值判断（ComfyUI 显示的空闲显存可能不反映 Ollama 的占用）。对象为本机的 Ollama（默认的 `127.0.0.1:11434`、Auto 标签的本地 LLM、决策模型）。使用 Ollama 时，Auto 标签的"卸载模型"也会卸载所有已加载的模型。不占用显存的模型（如设为常驻 CPU 的提示词翻译模型）不会被卸载。

### 用母语书写提示词（提示词翻译）

安装 [ComfyUI-Workflow-Studio](https://github.com/ketle-man/ComfyUI-Workflow-Studio) v0.9.10 或更高版本后，可在设置标签的"提示词翻译（Workflow Studio）"中，使用 Workflow Studio 的翻译功能（Ollama 本地模型，默认为 [PLaMo 3 Translate](https://huggingface.co/pfnet/plamo-3-translate-2b-GGUF)）将用日语等语言书写的提示词翻译成英语。适用于布局标签的 Generate、Image 标签的 I2I・Inpaint・Outpaint、脚本标签的半自动漫画批量生成（含各分格的图像提示词）、Nanobanana+ 标签的本地模式、Auto 标签和自动布局的图像生成（引擎为本地时），以及 MOSS-Image 的提示词和说明（caption）。Gemini（Nanobanana）可以直接理解日语，因此不翻译。

- 开启"使用提示词翻译"后，输入框下方会显示 🌐 按钮（可用"原文"恢复）。"生成时自动翻译"（默认开启）只翻译发送的内容，输入框中的文字保持不变。翻译失败时不生成。
- 逗号、`(word:1.2)`、`<lora:...>`、`{a|b}`、`BREAK` 等语法以及「」『』内的文字（招牌等绘制在图像中的文字）不翻译。MOSS-Image 的"绘制的文字"也不发送。MOSS-Image 的目标语言可选英语（默认）或中文（简体）。
- 模型、Ollama 的 URL、源语言和 GPU／常驻 CPU 与 Workflow Studio 的设置共享（模型也在 Workflow Studio 的设置界面中准备）。PLaMo 3 Translate 个人・非商业使用免费（PLaMo Community License）。

### 从 AI 智能体（Claude Code 等）使用（MCP 服务器）

Comic Creator 内置了 MCP 服务器（无需额外安装，默认关闭）。在设置标签的"MCP 服务器（AI 智能体联动）"中勾选"启用 MCP 服务器"，点击"注册到 Claude Code 的命令"中的"连同令牌一起复制"并在终端执行，即可从 Claude Code 使用。

```
claude mcp add --transport http comic-creator http://127.0.0.1:8188/ccc/mcp --header "Authorization: Bearer <token>"
```

- **可以做的事**：使用 MOSS-Image・Nanobanana 生成图像（AI 会收到缩小版以确认结果；MOSS-Image 还可以使用角色参考（SnapRef Moss），参考图可指定 input・output 文件夹中的图像，或素材库中的名称）、获取生成的图像、创作故事和脚本（与 Auto 标签相同的提示词；Gemini 或本地 OpenAI 兼容服务器）、读取脚本（JSON・行格式）、根据脚本生成分格模板（SVG）并计算对话气泡的位置与换行、把 OCR 结果转换为 MOSS-Image 布局、获取素材・模型・Nanobanana 历史・队列，以及调整显存。保存・删除素材和发送到 Eagle 仅在勾选"允许写入类工具"时可用。
- **制作漫画页面**：把脚本（或每页的布局）传给 `moss_generate_pages`，即可在后台生成多页，并保存带编号的图像和 zip；用 `get_moss_job` 查看进度。如果部分页面失败，或因取消、关闭 ComfyUI 而中断，可用 `resume_moss_job` 只把剩余页面画到同一文件夹。加上 `request_key`（请求的名称）后，即使 AI 重复同一请求也不会重复绘制。`compose_page_layout` 返回的 `moss_layout` 可以直接作为 `moss_generate` 的 `layout`。分格边框的粗细和颜色、分格间距、页面背景色用 `layout.frame` 指定。加上 `draw_mode=panels` 会逐格绘制（较慢，但不容易混入其他分格的内容），并可用 `characters` 指定角色外貌或参考图像。
- **文字的方式**：`text_mode=model`（默认）由 MOSS-Image 连文字一起绘制。`text_mode=overlay` 先生成没有文字的画面，再用 ComfyUI 所在电脑的字体绘制分格边框、对话框（形状、尾巴）和文字（字体、大小、粗体、描边）。文字不会出错，`letter_page` 可以只替换台词，`psd` 可以保存画面、边框、对话框、文字分图层的 PSD（文字为图像图层）。可用字体见 `list_fonts`。
- **检查与修正**：`verify_text` 用 Ollama 的 OCR 模型（PaddleOCR-VL、GLM-OCR、LightOnOCR）读回文字，只重画有误的分格。`moss_redraw_panel` 只重画指定的一个分格。对话框挡住脸时，把脸部位置写入 `layout.avoid` 并调用 `letter_page`，就只会移动对话框。`get_output_image` 的 `original` 返回原尺寸图像，`bundle_images` 生成 zip。
- **连接方式**：Streamable HTTP（`POST /ccc/mcp`，仅 JSON 响应）。无法注册 URL 的应用（如 Claude Desktop）请使用附带的 stdio 桥接 `tools/ccc_mcp_stdio.py`（仅用标准库，Python 3.9 以上）。设置标签中会显示配置示例。
- **安全限制**：连接时始终需要令牌（Bearer）。浏览器中打开的其他网站（Origin 不是 localhost）的连接会被拒绝。令牌和设置保存在插件文件夹的 `mcp_token.txt`・`mcp_config.json` 中，不纳入 git。如果用 `--listen` 将 ComfyUI 公开到局域网，同一局域网内的设备只要有令牌也能连接。令牌的显示・重新生成以及 MCP 开关的更改，需要输入 操作时写入插件文件夹 `mcp_code.txt` 的确认码（输入一次后 10 分钟内有效）。在无法使用设置标签的环境中，请直接编辑插件文件夹中的 `mcp_config.json`（`{"enabled": true, "allow_write": false}`）和 `mcp_token.txt`（不易猜到的长字符串）。若使用 localhost・IP 地址以外的主机名打开并修改这些设置，请在环境变量 `CCC_MCP_ALLOWED_HOSTS`（逗号分隔）中写入主机名。

### 可选依赖

安装以下自定义节点后可启用对应功能。未安装时不影响其他功能的使用。

| 联动节点 | 启用的功能 |
|---|---|
| **comfyui-vrm-pose-editor** | 排版标签・Image标签的 3D姿势／3D文字（手动安装时请将文件夹命名为 `comfyui-vrm-pose-editor`） |
| **ComfyUI-VRM-Pose-Studio** | 用 VRM Pose Studio 打开排版标签“3D姿势”的 🎛 Editor（在设置标签的“3D姿势编辑器”中切换） |
| **ComfyUI-Image-Prompt-Creator** | 通过图片选择来制作脚本标签中各分格的图像提示词，并可将样图放入分格作为 I2I 底图 |
| **ComfyUI-Workflow-Studio** | I2I联动、Image标签的Inpaint、提示词翻译（v0.9.10 及以上）、workflow studio标签的嵌入式图库、从图库标签发送视频（MP4，视频工具） |
| **comfyUI-particle-pixijs** | 排版标签"图像"子标签及Image标签的 PixiJS FX（粒子・滤镜效果弹窗） |

## 使用方法

1. 通过顶部工具栏的 **CC** 按钮打开 Comic Creator
2. 在"页面"标签的"作品管理"中输入作品名称和尺寸，点击"新建"（会自动跳转到排版标签）
3. 在排版标签左侧的素材面板"模板"中选择模板，点击"作为页面插入"
4. 在分格中放置并编辑图像、对话气泡、文字（文字内容在右侧面板的「属性」中编辑），然后点击 💾（保存）
5. 重复使用◀▶翻页和插入模板来创建多个页面
6. 在"页面"标签的"输出"中指定格式和范围后保存

完整使用说明请参阅应用内的"帮助"标签（支持日语・英语・中文，并可搜索）。

## 截图

<p>
  <img src="docs/2_layout.png" width="260" alt="排版标签">
  <img src="docs/3_image.png" width="260" alt="Image标签">
  <img src="docs/4_font.png" width="260" alt="字体管理标签">
</p>
<p>
  <img src="docs/5_nanobanana.png" width="260" alt="Nanobanana+标签">
  <img src="docs/6_script.png" width="260" alt="脚本标签">
  <img src="docs/7_help.png" width="260" alt="帮助标签">
</p>
<p>
  <img src="docs/19_moss.png" width="260" alt="MOSS-Image标签（用方框指定分格、角色和台词的位置后生成）">
  <img src="docs/18_ocr.png" width="260" alt="OCR标签（检测文字、气泡、分格和角色）">
</p>
<p>
  <img src="docs/20_auto.png" width="260" alt="Auto标签（从故事到脚本和排版）">
  <img src="docs/21_ai_chat.png" width="260" alt="AI聊天（通过对话在页面中添加气泡）">
</p>
<p>
  <img src="docs/8_template_create.png" width="260" alt="模板创建向导">
  <img src="docs/9_wfmgallery.png" width="260" alt="workflow studio 图库标签">
</p>
<p>
  <img src="docs/11_pixifx.png" width="260" alt="PixiJS FX 多滤镜叠加与排序">
  <img src="docs/12_halftone.png" width="260" alt="半调网点图案生成">
</p>
<p>
  <img src="docs/13_manga_effects.png" width="260" alt="漫画效果 集中线">
  <img src="docs/14_bgpattern.png" width="260" alt="背景图案 麻叶纹">
</p>
<p>
  <img src="docs/15_subpanel.png" width="260" alt="子画格">
  <img src="docs/16_3dtext.png" width="260" alt="3D文字">
</p>
<p>
  <img src="docs/17_3DPose_1.png" width="260" alt="3D姿势工具栏（🎛 Editor 按钮）">
  <img src="docs/17_3DPose_2.png" width="260" alt="Light & Pose Editor（Light/pose/Image标签、关键帧时间线）">
</p>

## 使用手册

附带不含截图的入门手册（适用于 v1.100.0）。简体中文版位于 [docs/manual/zh/](docs/manual/zh/)，日文版位于 [docs/manual/ja/](docs/manual/ja/)，英文版位于 [docs/manual/en/](docs/manual/en/)。请从各文件夹的 `00_目录.md`（日文为 `00_目次.md`，英文为 `00_Contents.md`）开始阅读。

带截图的 EPUB 版（日文、英文、中文）发布在 [Google 云端硬盘共享文件夹](https://drive.google.com/drive/folders/1FE3RyYejQftbsK1kBnFwEi1SEjfJHF4Z) 中。

## 架构

```
comfyui-comic-creator/
├── __init__.py              # ComfyUI扩展入口（WEB_DIRECTORY、路由注册）
├── py/
│   ├── ccc.py                 # aiohttp 路由处理程序
│   ├── config.py              # 路径・常量定义
│   ├── mcp_routes.py          # MCP 服务器的接口・设置 API
│   └── mcp_server/            # MCP 服务器本体（协议・认证・工具，分格/气泡/OCR 逻辑的 Python 版、文字排入、多页生成）
├── templates/
│   └── index.html             # SPA主体（静态HTML，带data-i18n属性）
├── static/
│   ├── js/
│   │   ├── main/                # main.js拆分文件（状态管理、各标签逻辑）
│   │   ├── image-tab.js         # Image标签控制器
│   │   ├── image-tab/           # Image标签专用工具（DrawTool/ShapeTool/FillTool/MaskTool等）
│   │   ├── i18n.js              # 多语言词典（ja/en/zh）+ t()
│   │   ├── nanobanana.js        # Nanobanana（Gemini API）联动
│   │   ├── moss.js              # MOSS-Image（本地生成・布局编辑器）
│   │   ├── ocr-core.js       # OCR 标签页逻辑（检测输出解析、MOSS 转换，不依赖 DOM）
│   │   ├── ocr-table-core.js # OCR标签的表格（解析、核对、编辑、导出，不依赖 DOM）
│   │   ├── ocr-table-modal.js # OCR标签：确认・修改表格的弹窗
│   │   ├── auto-ai-client.js    # Auto标签页 LLM客户端（本地LLM / Gemini）
│   │   ├── auto-story-core.js   # Auto标签页 脚本提示词与解析（不依赖DOM）
│   │   ├── auto-decision.js     # Auto标签页 用决策模型推断对话框形状・分格重要度
│   │   ├── decision-client.js   # 决策模型客户端（共享Workflow Studio的设置）
│   │   ├── balloon-fit-core.js  # 对话框与文字大小的自动计算（不依赖DOM）
│   │   ├── kinsoku.js           # 对话气泡文字换行（禁则处理，不依赖DOM）
│   │   ├── mcp-settings.js      # 设置标签"MCP 服务器"栏
│   │   ├── pixifx.js            # PixiJS FX联动
│   │   └── vendor/              # 随应用打包的库（jsPDF/JSZip，用于离线环境）
│   └── css/
├── web/comfyui/
│   └── ccc_menu.js             # 在ComfyUI顶部工具栏注册启动按钮
├── assets/                     # 内置模板、对话气泡、素材文件夹
├── tools/
│   └── ccc_mcp_stdio.py        # MCP 的 stdio ↔ HTTP 桥接（用于 Claude Desktop 等）
└── docs/                       # README用截图
```

### API 接口（节选）

| 方法 | 路径 | 用途 |
|----------|------|------|
| GET | `/ccc` | SPA 入口 |
| GET | `/api/ccc/refresh-assets` | 重新生成素材列表 |
| POST | `/api/ccc/nanobanana/generate` | 生成 Nanobanana 图像 |
| POST | `/api/ccc/moss/generate` | 生成 MOSS-Image 图像（本地） |
| POST | `/api/ccc/moss/layout-prompt` | 生成 MOSS-Image 布局 JSON |
| POST | `/api/ccc/auto/gemini-text` | Auto标签页的Gemini文本生成 |
| POST | `/api/ccc/auto/unsloth-proxy` | Auto标签页的Unsloth转发（LLM・决策模型） |
| POST | `/api/ccc/save-auto-image` | 保存Auto标签页生成的图像 |
| POST | `/api/ccc/save-image-project` | 保存 Image 标签项目 |
| POST | `/api/ccc/video/upload` | 上传视频（MP4） |
| POST | `/api/ccc/eagle/add` | 保存图像到 Eagle |
| POST | `/api/ccc/vram/prepare` | 图像生成前的显存调整（卸载 Ollama 模型） |
| POST | `/ccc/mcp` | MCP 服务器（Streamable HTTP，需要令牌） |
| GET/POST | `/api/ccc/mcp/status` `config` `token` `unlock` | 设置标签的 MCP 服务器栏（状态・启用・令牌） |
| POST | `/api/ccc/local-gmic/open_in_gui_b64` | 启动 G'MIC Qt GUI |
| GET | `/api/ccc/local-gmic/status/{job_id}` | 获取 G'MIC 任务状态 |

## 许可证

MIT License — 详见 [LICENSE](LICENSE)。

## 致谢

- **[comfyui-vrm-pose-editor](https://github.com/ketle-man/comfyui-vrm-pose-editor)** — 提供3D姿势编辑功能，以及3D文字功能所使用的Three.js相关资源（渲染器・MToon材质等）的配套节点
- **[ComfyUI-VRM-Pose-Studio](https://github.com/ketle-man/ComfyUI-VRM-Pose-Studio)** — 可作为3D姿势 🎛 Editor 切换目标的全浏览器3D场景／姿势工作室，支持多个VRM模型、相机和时间轴（配套节点）
- **[ComfyUI-Workflow-Studio](https://github.com/ketle-man/ComfyUI-Workflow-Studio)** — 提供I2I联动和嵌入式图库功能的配套节点
- **[comfyUI-particle-pixijs](https://github.com/ketle-man/comfyUI-particle-pixijs)** — 提供PixiJS FX（粒子・滤镜效果）功能的配套节点
- **[comfyui-mask-editor-one](https://github.com/ketle-man/comfyui-mask-editor-one)** — 实现Image标签Mask工具及图层机制时参考的节点
- **[Unlimited-SVG](https://github.com/baidu/Unlimited-SVG)**（baidu）— 图像转 SVG 的模型。调用 [T8版](https://github.com/T8mars/Comfyui-Unlimited-SVG-T8)・[jtydhr88版](https://github.com/jtydhr88/ComfyUI-UnlimitedSVG)・[Nynxz版](https://github.com/Nynxz/ComfyUI-UnlimitedSVG)・[filliptm版](https://github.com/filliptm/ComfyUI-FL-UnlimitedSVG) 节点（仅 T8版经过实机验证，均未随附）
- **[ComfyUI-LiveChatStream](https://github.com/ketle-man/ComfyUI-LiveChatStream)** — VRAM 调整功能（生成图像前卸载 Ollama 模型以腾出显存）的移植来源节点
- **[PaddleOCR-VL-For-Manga](https://huggingface.co/jzhang533/PaddleOCR-VL-For-Manga)**（jzhang533，Apache 2.0）— OCR 标签页"裁剪重新识别"中推荐用于读取竖排・装饰文字的漫画专用 OCR 模型。基于 [PaddleOCR-VL](https://huggingface.co/PaddlePaddle/PaddleOCR-VL)（PaddlePaddle，Apache 2.0），Ollama 用 GGUF 版本为 [LunarOilRig/PaddleOCR-VL-manga-GGUF](https://huggingface.co/LunarOilRig/PaddleOCR-VL-manga-GGUF)。应用不内置该模型，需用户通过 Ollama 自行获取
- **[LightOnOCR-3](https://huggingface.co/lightonai/LightOnOCR-3-4B)**（LightOn，Apache 2.0）— OCR 标签页用于文字检测（内容和位置）的模型。Ollama 版本为 [maternion/LightOnOCR-3:4b](https://ollama.com/maternion/LightOnOCR-3:4b)。应用不内置，需用户通过 Ollama 自行获取
- **[Gemma 4](https://ollama.com/library/gemma4)**（Google）— OCR 标签页布局检测（分镜・角色・气泡等）的默认模型（`gemma4:e4b`）。不内置，通过 Ollama 获取
- **[WeVisOne-VL](https://huggingface.co/tencent/WeVisOne-VL-4B)**（Tencent，Apache 2.0）— OCR 标签页布局检测和 Image 标签页抠图中可选的模型（试用）。通过 [ComfyUI-WeVisOne-VL](https://huggingface.co/paralaif/ComfyUI-WeVisOne-VL)（paralaif，Apache 2.0）在 ComfyUI 上运行，不内置
- **[MOSS-Image](https://github.com/OpenMOSS/MOSS-Image)**（OpenMOSS，Apache 2.0）— MOSS-Image 标签页使用的图像生成模型。依赖 ComfyUI 本体的原生支持，模型不内置
- **[SnapRef Moss](https://huggingface.co/0ppxnhximxr/SnapRef-Moss-v4)**（Apache 2.0）— MOSS-Image 标签页“角色参考”使用的角色参考适配器（ComfyUI-SnapRef-Moss）。不内置，需用户自行安装。黑白转换使用 [comfyui_controlnet_aux](https://github.com/Fannovel16/comfyui_controlnet_aux) 的线稿提取和 comfyui-mangascreen 的网点化（均不内置）
- **[Ollama](https://ollama.com/)**（MIT）— OCR 标签页、Auto 标签页和 VRAM 调整使用的本地 LLM/VLM 运行环境
- 内置库（`static/js/vendor/`，各自的许可证见该文件夹内的 README）：[jsPDF](https://github.com/parallax/jsPDF)（MIT，PDF 导出）、[JSZip](https://github.com/Stuk/jszip)（MIT / GPLv3 双许可，zip 保存）、[opentype.js](https://github.com/opentypejs/opentype.js)（MIT，3D 文字的字体加载）
- 界面图标（`static/css/icons.css`）：[Lucide](https://github.com/lucide-icons/lucide)（ISC，部分来自 Feather，MIT；全文见 `static/css/icons.LICENSE.txt`）
- [psd-tools](https://github.com/psd-tools/psd-tools)（MIT）— Image 标签页的 PSD 读写（通过 `requirements.txt` 安装）
- [G'MIC](https://gmic.eu/) — 滤镜编辑功能（通过G'MIC Qt GUI外部可执行文件联动）
