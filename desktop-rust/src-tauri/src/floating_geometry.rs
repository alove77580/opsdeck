// 作者：Lethe；创建日期：2026-12-11。
// 悬浮窗统一使用物理坐标，兼容负坐标显示器和不同缩放比例。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Edge {
    None,
    Left,
    Right,
    Top,
    Bottom,
}

impl Edge {
    pub fn name(self) -> &'static str {
        match self {
            Self::None => "",
            Self::Left => "left",
            Self::Right => "right",
            Self::Top => "top",
            Self::Bottom => "bottom",
        }
    }
}

impl Rect {
    pub fn right(self) -> i32 {
        self.x.saturating_add(self.width)
    }
    pub fn bottom(self) -> i32 {
        self.y.saturating_add(self.height)
    }

    pub fn fit(mut self, area: Self) -> Self {
        self.width = self.width.clamp(1, area.width.max(1));
        self.height = self.height.clamp(1, area.height.max(1));
        self.x = self
            .x
            .clamp(area.x, area.right().saturating_sub(self.width).max(area.x));
        self.y = self.y.clamp(
            area.y,
            area.bottom().saturating_sub(self.height).max(area.y),
        );
        self
    }

    pub fn at_edge(mut self, area: Self, edge: Edge) -> Self {
        match edge {
            Edge::Left => self.x = area.x,
            Edge::Right => self.x = area.right() - self.width,
            Edge::Top => self.y = area.y,
            Edge::Bottom => self.y = area.bottom() - self.height,
            Edge::None => {}
        }
        self.fit(area)
    }

    pub fn dock(self, area: Self, threshold: i32) -> Edge {
        let candidates = [
            (self.x.abs_diff(area.x), Edge::Left),
            (self.right().abs_diff(area.right()), Edge::Right),
            (self.y.abs_diff(area.y), Edge::Top),
            (self.bottom().abs_diff(area.bottom()), Edge::Bottom),
        ];
        candidates
            .into_iter()
            .filter(|(distance, _)| *distance <= threshold.max(0) as u32)
            .min_by_key(|(distance, _)| *distance)
            .map(|(_, edge)| edge)
            .unwrap_or(Edge::None)
    }

    pub fn tab(self, area: Self, edge: Edge, scale: f64) -> Self {
        let vertical = matches!(edge, Edge::Left | Edge::Right);
        // 贴边缩小后展示精致迷你双圆环（5h / 7d 实时百分比），兼顾紧凑与高辨识度。
        let (width_logical, height_logical) = if vertical {
            (58.0, 118.0)
        } else {
            (176.0, 38.0)
        };
        Self {
            width: (width_logical * scale).round() as i32,
            height: (height_logical * scale).round() as i32,
            ..self
        }
        .fit(area)
        .at_edge(area, edge)
    }

    pub fn contains(self, x: f64, y: f64) -> bool {
        x >= self.x as f64
            && x < self.right() as f64
            && y >= self.y as f64
            && y < self.bottom() as f64
    }
}

pub(crate) fn default_rect(area: Rect, width: i32, height: i32) -> Rect {
    Rect {
        x: area.right().saturating_sub(width),
        y: area.y + (area.height - height).max(0) / 3,
        width,
        height,
    }
    .fit(area)
}

pub(crate) fn nearest_area(rect: Rect, areas: &[Rect]) -> Option<usize> {
    let cx = rect.x as i128 + rect.width as i128 / 2;
    let cy = rect.y as i128 + rect.height as i128 / 2;
    areas
        .iter()
        .enumerate()
        .max_by_key(|(_, area)| {
            let overlap = (rect.right().min(area.right()) as i64 - rect.x.max(area.x) as i64)
                .max(0)
                * (rect.bottom().min(area.bottom()) as i64 - rect.y.max(area.y) as i64).max(0);
            let dx = cx - cx.clamp(area.x as i128, area.right() as i128);
            let dy = cy - cy.clamp(area.y as i128, area.bottom() as i128);
            (overlap, -(dx * dx + dy * dy))
        })
        .map(|(index, _)| index)
}
