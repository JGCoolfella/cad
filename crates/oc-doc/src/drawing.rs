//! The drawing document (`DrawingDocument` in `src/drawing/types.ts`; work package H2a).
//!
//! A drawing refers to the parts (and, from H2b, assemblies) it shows; like an assembly it
//! never copies their geometry:
//! - `models`: the referenced documents, as an assembly's [`Component`]s (a file, the
//!   configuration shown), found by the assembly's path search (`oc_asm::locate`);
//! - [`Sheet`]: a sheet's size, scale, projection type (first or third angle) and sheet
//!   format (border and title block), and its views;
//! - [`View`]: a model view (an orientation of a model) or a view projected from another
//!   view, placed on the sheet by the centre of its box.
//!
//! Sheet coordinates are millimetres from the sheet's lower left corner, y up. A view's
//! geometry is computed (hidden-line removal on the engine, `drw_views`) and never stored
//! in the document. Its schema version line is its own ([`DRW_CURRENT_VERSION`],
//! [`DRW_MIGRATIONS`]).

use std::collections::HashSet;

use imbl::Vector;
use serde::de::Error as _;
use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::{Component, Id, Migrations, UnitSystem, Vec2};

/// The value of a drawing document's `format` field.
pub const DRW_FORMAT: &str = "opencad-drawing";

/// Drawing schema version written by this build.
///
/// - 1: models, sheets (size, scale, projection type, format), model and projected views
///   (H2a).
/// - 2: dimetric and trimetric model views, views projected diagonally, and `sheetScale` of
///   projected views, which otherwise follow their parent's scale (H2b; before it no command
///   gave a view its own scale).
pub const DRW_CURRENT_VERSION: u32 = 2;

/// 1 → 2: nothing to rewrite, only new values a version 1 drawing does not use.
fn drw_more_views(_: &mut serde_json::Map<String, serde_json::Value>) -> Result<(), String> {
    Ok(())
}

/// The drawing migrations of this build (`check()` keeps it a chain).
pub static DRW_MIGRATIONS: Migrations<'static> = Migrations {
    current: DRW_CURRENT_VERSION,
    steps: &[crate::Migration { from: 1, description: "more view orientations and diagonal projections", apply: drw_more_views }],
};

/// The `format` field: always `"opencad-drawing"`.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DrwFormat;

impl Serialize for DrwFormat {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(DRW_FORMAT)
    }
}

impl<'de> Deserialize<'de> for DrwFormat {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let s = String::deserialize(d)?;
        if s == DRW_FORMAT {
            Ok(DrwFormat)
        } else {
            Err(D::Error::custom(format!("format is {s:?}, expected {DRW_FORMAT:?}")))
        }
    }
}

/// The `version` field of a drawing; in memory always [`DRW_CURRENT_VERSION`].
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct DrwSchemaVersion;

impl Serialize for DrwSchemaVersion {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_u32(DRW_CURRENT_VERSION)
    }
}

impl<'de> Deserialize<'de> for DrwSchemaVersion {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let v = u32::deserialize(d)?;
        if v == DRW_CURRENT_VERSION {
            Ok(DrwSchemaVersion)
        } else {
            Err(D::Error::custom(format!("version is {v}, expected {DRW_CURRENT_VERSION} (migrate first)")))
        }
    }
}

/// First angle (ISO's default: the top view below the front view) or third angle (ANSI's:
/// the top view above).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Projection {
    First,
    Third,
}

/// A sheet's paper: a standard size by name (`A3`, `B (ANSI)`) or `Custom`, in millimetres.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SheetSize {
    pub name: String,
    pub width: f64,
    pub height: f64,
}

/// The orientation of a model view: a standard view of the model.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Orientation {
    Front,
    Back,
    Top,
    Bottom,
    Left,
    Right,
    Isometric,
    Dimetric,
    Trimetric,
}

/// Where a projected view lies from its parent (and so which way it looks at the model). A
/// view projected diagonally is an isometric view seen over that corner; it is not aligned
/// with its parent.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Side {
    Above,
    Below,
    Left,
    Right,
    AboveLeft,
    AboveRight,
    BelowLeft,
    BelowRight,
}

/// What a view is.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ViewKind {
    /// A standard orientation of a model (Model View; Standard 3 View's front view).
    Model { model: Id, orientation: Orientation },
    /// Projected from `parent`, on its `side` (Projected View; Standard 3 View's other two),
    /// aligned with it unless diagonal.
    Projected { parent: Id, side: Side },
}

/// Display Style of a view.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ViewStyle {
    Wireframe,
    HiddenLinesVisible,
    HiddenLinesRemoved,
    ShadedWithEdges,
    Shaded,
}

/// How a view shows tangent edges (right-click a view > Tangent Edge).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TangentEdges {
    Visible,
    WithFont,
    Removed,
}

/// A drawing view.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub id: Id,
    /// `Drawing View1`, …
    pub name: String,
    #[serde(flatten)]
    pub kind: ViewKind,
    /// The centre of the view's box on the sheet (mm).
    pub at: Vec2,
    /// Its own scale (`[1, 2]` is 1:2); absent: the parent's (a projected view), else the
    /// sheet's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scale: Option<[f64; 2]>,
    /// A projected view that uses the sheet's scale though its parent has its own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sheet_scale: Option<bool>,
    /// Absent: the parent's (a projected view), else the Options default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<ViewStyle>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tangent: Option<TangentEdges>,
}

/// A sheet.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Sheet {
    pub id: Id,
    /// `Sheet1`, …
    pub name: String,
    pub size: SheetSize,
    /// The sheet's scale (`[1, 2]` is 1:2): views use it unless they have their own.
    pub scale: [f64; 2],
    pub projection: Projection,
    /// The sheet format drawn (border, zones, title block) by name; absent: none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    pub views: Vector<View>,
}

/// A drawing document.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DrawingDocument {
    pub format: DrwFormat,
    pub version: DrwSchemaVersion,
    pub name: String,
    pub units: UnitSystem,
    /// The documents shown, as an assembly's components.
    pub models: Vector<Component>,
    pub sheets: Vector<Sheet>,
    /// Document Properties (drafting standard, …), keyed by option id, as a part's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub props: Option<std::sync::Arc<std::collections::BTreeMap<String, serde_json::Value>>>,
}

impl DrawingDocument {
    pub fn model(&self, id: &str) -> Option<&Component> {
        self.models.iter().find(|c| c.id == *id)
    }

    /// The view `id`, on any sheet.
    pub fn view(&self, id: &str) -> Option<&View> {
        self.sheets.iter().flat_map(|s| s.views.iter()).find(|v| v.id == *id)
    }

    /// The model a view shows: its own, or its parent's.
    pub fn model_of(&self, view: &View) -> Option<&Component> {
        let mut v = view;
        for _ in 0..=self.sheets.iter().map(|s| s.views.len()).sum::<usize>() {
            match &v.kind {
                ViewKind::Model { model, .. } => return self.model(model),
                ViewKind::Projected { parent, .. } => v = self.view(parent)?,
            }
        }
        None
    }

    /// Structural invariants: unique ids, views showing existing models, projected views
    /// with an existing parent on their own sheet and no cycles, positive sizes and scales.
    /// One message per problem.
    pub fn validate(&self) -> Vec<String> {
        let mut issues = Vec::new();
        let mut ids: HashSet<Id> = HashSet::new();
        let mut dup = |id: &Id, what: &str, issues: &mut Vec<String>| {
            if !ids.insert(id.clone()) {
                issues.push(format!("{what} id {id} is used twice"));
            }
        };
        for m in &self.models {
            dup(&m.id, "model", &mut issues);
            if m.path.is_empty() {
                issues.push(format!("model {} has no path", m.id));
            }
        }
        let ratio = |s: &[f64; 2]| s.iter().all(|x| x.is_finite() && *x > 0.0);
        for s in &self.sheets {
            dup(&s.id, "sheet", &mut issues);
            if !(s.size.width > 0.0 && s.size.height > 0.0 && s.size.width.is_finite() && s.size.height.is_finite()) {
                issues.push(format!("sheet {} has no size", s.id));
            }
            if !ratio(&s.scale) {
                issues.push(format!("sheet {} has an invalid scale", s.id));
            }
            for v in &s.views {
                dup(&v.id, "view", &mut issues);
                if v.scale.as_ref().is_some_and(|x| !ratio(x)) {
                    issues.push(format!("view {} has an invalid scale", v.id));
                }
                match &v.kind {
                    ViewKind::Model { model, .. } => {
                        if self.model(model).is_none() {
                            issues.push(format!("view {} shows missing model {model}", v.id));
                        }
                    }
                    ViewKind::Projected { parent, .. } => {
                        if !s.views.iter().any(|p| p.id == *parent) {
                            issues.push(format!("view {} is projected from {parent}, not a view of its sheet", v.id));
                        } else if self.model_of(v).is_none() {
                            issues.push(format!("view {} has no model view among its parents", v.id));
                        }
                    }
                }
            }
        }
        issues
    }
}
