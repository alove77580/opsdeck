// 作者：Lethe；创建日期：2026-12-27。
// 宿主节日主题语义令牌（供独立插件窗口与动态子窗口首帧注入，避免跨包复制节日 CSS）。
// 色板与 desktop-rust/src/seasonal-christmas.css 及 seasonal-holidays.css 一一对应；
// 默认皮肤（"default"）返回空对象，前端自动清除 --host-* 覆写以回退到各自 WinShun 默认色板。

/// 返回 `(light_json, dark_json)` 静态 JSON 字符串，均仅含编译期常量，无外部输入拼接。
pub fn host_theme_tokens_json(skin: &str) -> (&'static str, &'static str) {
    match skin {
        "christmas" => (
            r##"{"--host-bg":"#f8ecd6","--host-card":"#fffdf9","--host-card-sub":"#f5e9d8","--host-soft":"rgba(138,96,62,0.08)","--host-soft-hover":"rgba(138,96,62,0.14)","--host-border":"rgba(168,122,82,0.22)","--host-border-strong":"rgba(146,102,66,0.34)","--host-ink":"#2a1c16","--host-muted":"#694f41","--host-subtle":"#8f7363","--host-accent":"#265e42","--host-accent-hover":"#1d4a33","--host-accent-soft":"rgba(38,94,66,0.12)","--host-btn-primary-bg":"#265e42","--host-btn-primary-hover":"#1d4a33","--host-btn-primary-text":"#ffffff","--host-btn-primary-border":"rgba(255,255,255,0.12)","--host-input":"#fffaf2","--host-code-bg":"#f7ecdc","--host-ok":"#1c6e42","--host-ok-soft":"rgba(28,110,66,0.13)","--host-ok-border":"rgba(28,110,66,0.3)","--host-warn":"#a66308","--host-warn-soft":"rgba(214,146,28,0.15)","--host-warn-border":"rgba(186,122,22,0.34)","--host-danger":"#bd2620","--host-danger-soft":"rgba(189,38,32,0.12)","--host-danger-border":"rgba(189,38,32,0.3)"}"##,
            r##"{"--host-bg":"#1d1512","--host-card":"#271e1b","--host-card-sub":"#201815","--host-soft":"rgba(255,226,196,0.06)","--host-soft-hover":"rgba(255,226,196,0.11)","--host-border":"rgba(235,184,108,0.14)","--host-border-strong":"rgba(235,184,108,0.26)","--host-ink":"#fbf1e6","--host-muted":"#cbb5a3","--host-subtle":"#9a8272","--host-accent":"#f2af5c","--host-accent-hover":"#f5c46b","--host-accent-soft":"rgba(242,175,92,0.16)","--host-btn-primary-bg":"#e8b062","--host-btn-primary-hover":"#f2c074","--host-btn-primary-text":"#22160f","--host-btn-primary-border":"rgba(255,232,190,0.24)","--host-input":"rgba(255,226,196,0.06)","--host-code-bg":"#17100e","--host-ok":"#6fd196","--host-ok-soft":"rgba(111,209,150,0.16)","--host-ok-border":"rgba(111,209,150,0.32)","--host-warn":"#f7cc5e","--host-warn-soft":"rgba(247,204,94,0.16)","--host-warn-border":"rgba(247,204,94,0.36)","--host-danger":"#ff99a0","--host-danger-soft":"rgba(224,72,86,0.18)","--host-danger-border":"rgba(224,72,86,0.36)"}"##,
        ),
        "spring_festival" => (
            r##"{"--host-bg":"#fbf0e3","--host-card":"#fffcf8","--host-card-sub":"#f5e4d4","--host-soft":"rgba(164,68,58,0.07)","--host-soft-hover":"rgba(164,68,58,0.13)","--host-border":"rgba(184,98,76,0.21)","--host-border-strong":"rgba(164,68,58,0.33)","--host-ink":"#2c1716","--host-muted":"#6f4c49","--host-subtle":"#99746f","--host-accent":"#b82e2b","--host-accent-hover":"#962220","--host-accent-soft":"rgba(184,46,43,0.11)","--host-btn-primary-bg":"#b82e2b","--host-btn-primary-hover":"#962220","--host-btn-primary-text":"#ffffff","--host-btn-primary-border":"rgba(245,206,122,0.36)","--host-input":"#fffaf4","--host-code-bg":"#f7e9da","--host-ok":"#1d6b47","--host-ok-soft":"rgba(29,107,71,0.13)","--host-ok-border":"rgba(29,107,71,0.3)","--host-warn":"#a16207","--host-warn-soft":"rgba(217,154,38,0.15)","--host-warn-border":"rgba(217,154,38,0.34)","--host-danger":"#9d174d","--host-danger-soft":"rgba(157,23,77,0.12)","--host-danger-border":"rgba(157,23,77,0.3)"}"##,
            r##"{"--host-bg":"#1b1212","--host-card":"#261919","--host-card-sub":"#1f1415","--host-soft":"rgba(255,224,198,0.06)","--host-soft-hover":"rgba(255,224,198,0.11)","--host-border":"rgba(243,182,89,0.15)","--host-border-strong":"rgba(243,182,89,0.27)","--host-ink":"#fbf1e6","--host-muted":"#cfb2a8","--host-subtle":"#9e7f76","--host-accent":"#f3b659","--host-accent-hover":"#f7c979","--host-accent-soft":"rgba(243,182,89,0.16)","--host-btn-primary-bg":"#eab152","--host-btn-primary-hover":"#f5c36c","--host-btn-primary-text":"#22130e","--host-btn-primary-border":"rgba(255,234,188,0.24)","--host-input":"rgba(255,224,198,0.06)","--host-code-bg":"#140d0e","--host-ok":"#6fd196","--host-ok-soft":"rgba(111,209,150,0.15)","--host-ok-border":"rgba(111,209,150,0.3)","--host-warn":"#f7cc5e","--host-warn-soft":"rgba(247,204,94,0.15)","--host-warn-border":"rgba(247,204,94,0.34)","--host-danger":"#f9a8d4","--host-danger-soft":"rgba(219,39,119,0.2)","--host-danger-border":"rgba(249,168,212,0.38)"}"##,
        ),
        "new_year" => (
            r##"{"--host-bg":"#eef4fc","--host-card":"#ffffff","--host-card-sub":"#e7effa","--host-soft":"rgba(40,87,168,0.06)","--host-soft-hover":"rgba(40,87,168,0.11)","--host-border":"rgba(40,87,168,0.17)","--host-border-strong":"rgba(40,87,168,0.29)","--host-ink":"#132038","--host-muted":"#526480","--host-subtle":"#7d8fa8","--host-accent":"#2857a8","--host-accent-hover":"#1e4488","--host-accent-soft":"rgba(40,87,168,0.11)","--host-btn-primary-bg":"#2857a8","--host-btn-primary-hover":"#1e4488","--host-btn-primary-text":"#ffffff","--host-btn-primary-border":"rgba(255,255,255,0.16)","--host-input":"#f7faff","--host-code-bg":"#ebf1fa","--host-ok":"#059669","--host-ok-soft":"rgba(16,185,129,0.11)","--host-ok-border":"rgba(16,185,129,0.28)","--host-warn":"#b45309","--host-warn-soft":"rgba(212,163,59,0.15)","--host-warn-border":"rgba(212,163,59,0.34)","--host-danger":"#dc2626","--host-danger-soft":"rgba(239,68,68,0.1)","--host-danger-border":"rgba(239,68,68,0.28)"}"##,
            r##"{"--host-bg":"#0f1627","--host-card":"#162038","--host-card-sub":"#121a2e","--host-soft":"rgba(148,184,242,0.07)","--host-soft-hover":"rgba(148,184,242,0.13)","--host-border":"rgba(148,184,242,0.16)","--host-border-strong":"rgba(240,196,108,0.28)","--host-ink":"#eef4fc","--host-muted":"#9fb2cf","--host-subtle":"#7185a4","--host-accent":"#f0c46c","--host-accent-hover":"#f6d58e","--host-accent-soft":"rgba(240,196,108,0.15)","--host-btn-primary-bg":"#eab95c","--host-btn-primary-hover":"#f5cd7c","--host-btn-primary-text":"#10192b","--host-btn-primary-border":"rgba(255,238,196,0.22)","--host-input":"rgba(148,184,242,0.07)","--host-code-bg":"#0b101e","--host-ok":"#34d399","--host-ok-soft":"rgba(52,211,153,0.13)","--host-ok-border":"rgba(52,211,153,0.3)","--host-warn":"#fbbf24","--host-warn-soft":"rgba(251,191,36,0.14)","--host-warn-border":"rgba(251,191,36,0.32)","--host-danger":"#f87171","--host-danger-soft":"rgba(239,68,68,0.15)","--host-danger-border":"rgba(239,68,68,0.34)"}"##,
        ),
        "dragon_boat" => (
            r##"{"--host-bg":"#eef5ee","--host-card":"#fbfffb","--host-card-sub":"#e4f0e5","--host-soft":"rgba(45,106,79,0.07)","--host-soft-hover":"rgba(45,106,79,0.12)","--host-border":"rgba(45,106,79,0.17)","--host-border-strong":"rgba(45,106,79,0.29)","--host-ink":"#162820","--host-muted":"#4b685a","--host-subtle":"#769184","--host-accent":"#2d6a4f","--host-accent-hover":"#21523c","--host-accent-soft":"rgba(45,106,79,0.12)","--host-btn-primary-bg":"#2d6a4f","--host-btn-primary-hover":"#21523c","--host-btn-primary-text":"#ffffff","--host-btn-primary-border":"rgba(255,255,255,0.14)","--host-input":"#f5faf5","--host-code-bg":"#e8f2e9","--host-ok":"#1c6e42","--host-ok-soft":"rgba(28,110,66,0.12)","--host-ok-border":"rgba(28,110,66,0.28)","--host-warn":"#b45309","--host-warn-soft":"rgba(199,139,42,0.15)","--host-warn-border":"rgba(199,139,42,0.34)","--host-danger":"#dc2626","--host-danger-soft":"rgba(239,68,68,0.1)","--host-danger-border":"rgba(239,68,68,0.28)"}"##,
            r##"{"--host-bg":"#111b17","--host-card":"#182620","--host-card-sub":"#14201b","--host-soft":"rgba(110,196,156,0.07)","--host-soft-hover":"rgba(110,196,156,0.13)","--host-border":"rgba(110,196,156,0.15)","--host-border-strong":"rgba(110,196,156,0.27)","--host-ink":"#edf7f1","--host-muted":"#9ebdae","--host-subtle":"#6e8f7f","--host-accent":"#6ec49c","--host-accent-hover":"#88d4b0","--host-accent-soft":"rgba(110,196,156,0.15)","--host-btn-primary-bg":"#6ec49c","--host-btn-primary-hover":"#88d4b0","--host-btn-primary-text":"#0f1c16","--host-btn-primary-border":"rgba(206,248,228,0.22)","--host-input":"rgba(110,196,156,0.07)","--host-code-bg":"#0d1612","--host-ok":"#6ee7b7","--host-ok-soft":"rgba(110,231,183,0.13)","--host-ok-border":"rgba(110,231,183,0.28)","--host-warn":"#fbbf24","--host-warn-soft":"rgba(251,191,36,0.14)","--host-warn-border":"rgba(251,191,36,0.32)","--host-danger":"#f87171","--host-danger-soft":"rgba(239,68,68,0.15)","--host-danger-border":"rgba(239,68,68,0.34)"}"##,
        ),
        "mid_autumn" => (
            r##"{"--host-bg":"#f0f2fa","--host-card":"#fcfdff","--host-card-sub":"#e8ebf6","--host-soft":"rgba(53,75,130,0.06)","--host-soft-hover":"rgba(53,75,130,0.11)","--host-border":"rgba(53,75,130,0.17)","--host-border-strong":"rgba(53,75,130,0.29)","--host-ink":"#1a2136","--host-muted":"#59627d","--host-subtle":"#838ba4","--host-accent":"#354b82","--host-accent-hover":"#283a68","--host-accent-soft":"rgba(53,75,130,0.11)","--host-btn-primary-bg":"#354b82","--host-btn-primary-hover":"#283a68","--host-btn-primary-text":"#ffffff","--host-btn-primary-border":"rgba(255,255,255,0.14)","--host-input":"#f6f7fc","--host-code-bg":"#eaedf7","--host-ok":"#059669","--host-ok-soft":"rgba(16,185,129,0.11)","--host-ok-border":"rgba(16,185,129,0.28)","--host-warn":"#b45309","--host-warn-soft":"rgba(212,160,58,0.15)","--host-warn-border":"rgba(212,160,58,0.34)","--host-danger":"#dc2626","--host-danger-soft":"rgba(239,68,68,0.1)","--host-danger-border":"rgba(239,68,68,0.28)"}"##,
            r##"{"--host-bg":"#131624","--host-card":"#1a1f33","--host-card-sub":"#161a2b","--host-soft":"rgba(160,176,226,0.07)","--host-soft-hover":"rgba(160,176,226,0.13)","--host-border":"rgba(160,176,226,0.16)","--host-border-strong":"rgba(242,208,128,0.27)","--host-ink":"#f4f1ea","--host-muted":"#b0b4cb","--host-subtle":"#7d829c","--host-accent":"#f2d080","--host-accent-hover":"#f7de9f","--host-accent-soft":"rgba(242,208,128,0.15)","--host-btn-primary-bg":"#ecc872","--host-btn-primary-hover":"#f5d88f","--host-btn-primary-text":"#161926","--host-btn-primary-border":"rgba(255,244,206,0.24)","--host-input":"rgba(160,176,226,0.07)","--host-code-bg":"#0f121e","--host-ok":"#34d399","--host-ok-soft":"rgba(52,211,153,0.13)","--host-ok-border":"rgba(52,211,153,0.3)","--host-warn":"#fbbf24","--host-warn-soft":"rgba(251,191,36,0.14)","--host-warn-border":"rgba(251,191,36,0.32)","--host-danger":"#f87171","--host-danger-soft":"rgba(239,68,68,0.15)","--host-danger-border":"rgba(239,68,68,0.34)"}"##,
        ),
        "national_day" => (
            r##"{"--host-bg":"#faf0e6","--host-card":"#fffdf9","--host-card-sub":"#f5e6d8","--host-soft":"rgba(169,38,42,0.07)","--host-soft-hover":"rgba(169,38,42,0.12)","--host-border":"rgba(169,38,42,0.19)","--host-border-strong":"rgba(169,38,42,0.31)","--host-ink":"#2b1819","--host-muted":"#6c4c4d","--host-subtle":"#967373","--host-accent":"#a9262a","--host-accent-hover":"#891d20","--host-accent-soft":"rgba(169,38,42,0.11)","--host-btn-primary-bg":"#a9262a","--host-btn-primary-hover":"#891d20","--host-btn-primary-text":"#ffffff","--host-btn-primary-border":"rgba(244,193,93,0.34)","--host-input":"#fffaf5","--host-code-bg":"#f7e9dc","--host-ok":"#1d6b47","--host-ok-soft":"rgba(29,107,71,0.13)","--host-ok-border":"rgba(29,107,71,0.3)","--host-warn":"#a16207","--host-warn-soft":"rgba(212,156,42,0.15)","--host-warn-border":"rgba(212,156,42,0.34)","--host-danger":"#9d174d","--host-danger-soft":"rgba(157,23,77,0.12)","--host-danger-border":"rgba(157,23,77,0.3)"}"##,
            r##"{"--host-bg":"#1c1314","--host-card":"#271a1c","--host-card-sub":"#201516","--host-soft":"rgba(255,224,198,0.06)","--host-soft-hover":"rgba(255,224,198,0.11)","--host-border":"rgba(244,193,93,0.15)","--host-border-strong":"rgba(244,193,93,0.27)","--host-ink":"#fbf2e7","--host-muted":"#cfb4ac","--host-subtle":"#9c8078","--host-accent":"#f4c15d","--host-accent-hover":"#f8d27d","--host-accent-soft":"rgba(244,193,93,0.16)","--host-btn-primary-bg":"#edba56","--host-btn-primary-hover":"#f6ca73","--host-btn-primary-text":"#21130e","--host-btn-primary-border":"rgba(255,236,188,0.24)","--host-input":"rgba(255,224,198,0.06)","--host-code-bg":"#150e0f","--host-ok":"#6fd196","--host-ok-soft":"rgba(111,209,150,0.15)","--host-ok-border":"rgba(111,209,150,0.3)","--host-warn":"#f7cc5e","--host-warn-soft":"rgba(247,204,94,0.15)","--host-warn-border":"rgba(247,204,94,0.34)","--host-danger":"#f9a8d4","--host-danger-soft":"rgba(219,39,119,0.2)","--host-danger-border":"rgba(249,168,212,0.38)"}"##,
        ),
        "halloween" => (
            r##"{"--host-bg":"#f2eef6","--host-card":"#fdfcff","--host-card-sub":"#eae4f0","--host-soft":"rgba(94,62,138,0.07)","--host-soft-hover":"rgba(94,62,138,0.12)","--host-border":"rgba(94,62,138,0.18)","--host-border-strong":"rgba(194,89,20,0.3)","--host-ink":"#241c2c","--host-muted":"#625570","--host-subtle":"#8b7e9a","--host-accent":"#c25914","--host-accent-hover":"#a0470e","--host-accent-soft":"rgba(194,89,20,0.11)","--host-btn-primary-bg":"#c25914","--host-btn-primary-hover":"#a0470e","--host-btn-primary-text":"#ffffff","--host-btn-primary-border":"rgba(255,255,255,0.14)","--host-input":"#f8f6fb","--host-code-bg":"#ece7f2","--host-ok":"#059669","--host-ok-soft":"rgba(16,185,129,0.11)","--host-ok-border":"rgba(16,185,129,0.28)","--host-warn":"#b45309","--host-warn-soft":"rgba(224,122,36,0.14)","--host-warn-border":"rgba(224,122,36,0.32)","--host-danger":"#dc2626","--host-danger-soft":"rgba(239,68,68,0.1)","--host-danger-border":"rgba(239,68,68,0.28)"}"##,
            r##"{"--host-bg":"#17121f","--host-card":"#20182c","--host-card-sub":"#1b1425","--host-soft":"rgba(167,139,250,0.08)","--host-soft-hover":"rgba(167,139,250,0.14)","--host-border":"rgba(167,139,250,0.17)","--host-border-strong":"rgba(245,158,66,0.29)","--host-ink":"#f5f0fb","--host-muted":"#b7a8c9","--host-subtle":"#867699","--host-accent":"#f59e42","--host-accent-hover":"#f9b568","--host-accent-soft":"rgba(245,158,66,0.16)","--host-btn-primary-bg":"#ee973c","--host-btn-primary-hover":"#f7ad5c","--host-btn-primary-text":"#1c1222","--host-btn-primary-border":"rgba(255,224,184,0.22)","--host-input":"rgba(167,139,250,0.08)","--host-code-bg":"#110d17","--host-ok":"#34d399","--host-ok-soft":"rgba(52,211,153,0.13)","--host-ok-border":"rgba(52,211,153,0.3)","--host-warn":"#fbbf24","--host-warn-soft":"rgba(251,191,36,0.14)","--host-warn-border":"rgba(251,191,36,0.32)","--host-danger":"#f87171","--host-danger-soft":"rgba(239,68,68,0.15)","--host-danger-border":"rgba(239,68,68,0.34)"}"##,
        ),
        _ => (r##"{}"##, r##"{}"##),
    }
}

/// 所有已知的宿主主题变量名，用于在切回默认皮肤时精准清除覆写而不影响其他内联样式。
pub const HOST_THEME_TOKEN_KEYS: &[&str] = &[
    "--host-bg",
    "--host-card",
    "--host-card-sub",
    "--host-soft",
    "--host-soft-hover",
    "--host-border",
    "--host-border-strong",
    "--host-ink",
    "--host-muted",
    "--host-subtle",
    "--host-accent",
    "--host-accent-hover",
    "--host-accent-soft",
    "--host-btn-primary-bg",
    "--host-btn-primary-hover",
    "--host-btn-primary-text",
    "--host-btn-primary-border",
    "--host-input",
    "--host-code-bg",
    "--host-ok",
    "--host-ok-soft",
    "--host-ok-border",
    "--host-warn",
    "--host-warn-soft",
    "--host-warn-border",
    "--host-danger",
    "--host-danger-soft",
    "--host-danger-border",
];

/// 生成独立插件窗口的外观扩展包自定义 CSS 注入/清除脚本（通过 JSON 转义并写入 `textContent`，无 HTML 拼接）。
pub fn plugin_css_sync_script(css: Option<&str>) -> String {
    match css {
        Some(raw) => {
            let encoded = serde_json::to_string(raw)
                .unwrap_or_else(|_| "\"\"".into())
                .replace('\u{2028}', "\\u2028")
                .replace('\u{2029}', "\\u2029");
            format!(
                "(function(){{if(window!==window.top||location.pathname.indexOf('/packs/')===0)return;var apply=function(){{var id='opsdeck-theme-pack-plugin-css';var el=document.getElementById(id);var root=document.head||document.documentElement;if(!root)return;if(!el){{el=document.createElement('style');el.id=id;root.appendChild(el);}}el.textContent={encoded};}};apply();if(document.readyState==='loading'){{document.addEventListener('DOMContentLoaded',apply,{{once:true}});}}}})();"
            )
        }
        None => "(function(){if(window!==window.top||location.pathname.indexOf('/packs/')===0)return;var el=document.getElementById('opsdeck-theme-pack-plugin-css');if(el&&el.parentNode)el.parentNode.removeChild(el);})();".into(),
    }
}
