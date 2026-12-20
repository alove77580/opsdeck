# 助手形象资源来源

整理：Lethe；创建日期：2026-10-29。

本目录保留第三方原始素材与运行时，第三方注释、名称和许可证保持原文。

- 模型集合：https://github.com/xiazeyu/live2d-widget-models 。模型取自 npm 同名 live2d-widget-model-* 包 1.0.5，包含 Shizuku、Haru（01）、Haruto、Hibiki、Koharu、Izumi、Hijiki、Tororo、Wanko、Z16。Haru 的入口文件重命名为 haru.model.json，内部素材路径保持不变。
- 新增精选模型：https://github.com/Eikanya/Live2d-model ，取自 Live2D 目录中的 Live2dRem-master.zip、Live2dMashiro.zip、康纳live2d.zip、纱雾live2d.zip、加藤惠live2d.zip。收录雷姆、真白三套装束、康娜、纱雾和加藤惠，共七个形象，资源保存在 featured/。归档包中的网页脚本不随应用执行，未使用的音频和嵌套归档不随应用分发。雷姆与真白归档内附的 GPL v2 许可分别保存在 featured/REM-LICENSE、featured/MASHIRO-LICENSE；其他人物资源的原作权利不因集合收录而转移。
- 新增幻想及工坊模型：https://github.com/fghrsh/live2d_api ，收录 Potion-Maker 的 Pio、Tia，bilibili-live 的 22、33，KantaiCollection 的丛云，以及 HyperdimensionNeptunia 的十四套形象，共十九个形象。资源保存在 library/model/，保留原目录结构与共享动作路径；仅下载入口引用的模型、贴图、动作、表情及物理文件，移除声音引用。集合许可保存在 library/LICENSE，人物与模型权利仍属于原作者。
- 交互参考：https://github.com/stevenjoezhang/live2d-widget 。参考模型选择、贴边隐藏与展示设置的思路；本项目使用现有 Pixi 运行时独立实现，不运行该仓库的网页脚本。
- 当前合计三十六个 Live2D 形象，另保留默认小柚。形象清单见前端 assistantModels.json 与 assistantAppearance.ts，部分角色提供不同装束。缩略图在可见时逐个本地绘制并复用快照，不为全部卡片同时创建画布。
- 模型集合仓库许可见 MODELS-LICENSE；该许可不替代具体人物、模型原作者及 Live2D 的权利和使用条款。二次分发及商业使用需分别核对原作者授权。
- PixiJS 6.5.10：https://github.com/pixijs/pixijs ，MIT 许可见 runtime/PIXI-LICENSE。
- pixi-live2d-display 0.4.0：https://github.com/guansss/pixi-live2d-display ，MIT 许可见 runtime/DISPLAY-LICENSE。
- Cubism 2 Core：https://github.com/dylanNew/live2d/blob/master/webgl/Live2D/lib/live2d.min.js ，通过 jsDelivr 获取并本地保存；此运行时归 Live2D 所有，不按上述 MIT 许可重新授权。相关 SDK 条款：https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html 。

模型和运行时本地提供，不在用户打开形象时向第三方请求资源。只在需要 Live2D 形象及缩略图时加载运行时；页面或画布隐藏时暂停，组件移除时销毁画布。切换期间保留原有形象，首次加载使用加载提示或本会话快照；新模型首帧绘制成功后才切换，失败时保留原形象并提示重选，无可用旧形象时回退小柚。

登录页面设计参考：https://github.com/themesberg/flowbite-admin-dashboard/blob/main/content/authentication/sign-in.html 。仅参考表单留白与层级，布局、插画与样式由本项目独立实现，未引入 Flowbite 或 Tailwind 依赖。
