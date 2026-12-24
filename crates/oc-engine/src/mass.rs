//! Evaluate > Mass Properties (H1a), parts and assemblies.
//!
//! Every value comes from the kernel's integration of the B-rep (`Kernel::mass_properties`,
//! or `mass_properties_within` for the dialog's Accuracy Level) and is combined exactly by
//! `oc_kernel::mass`: densities, placements, the parallel axis theorem, overrides, the
//! principal axes and the output coordinate system. Units in replies: kilograms,
//! millimetres, kg·mm²; tensors are inertia tensors (`I_xy = −∫xy dm`). The webview converts
//! to the document's or the dialog's units and notation (`src/app/massProps.ts`).
//!
//! Densities follow the part: its material's (the webview sends the material library's
//! densities by name), else Document Properties > Material Properties > Density
//! (`material.density`), else 1000 kg/m³, as SOLIDWORKS.
use crate::engine::Reply;
use oc_asm::Assembler;
use oc_asm::Built;
use oc_doc::{Id, MassOverride, PartDocument};
use oc_kernel::mass::Frame;
use oc_kernel::{Inertial, Kernel, MassProps, P3};
use oc_kernel_occt::OcctKernel;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::Instant;

/// kg per mm³ for one kg/m³.
const PER_MM3: f64 = 1e-9;
/// SOLIDWORKS' density without a material.
pub const DEFAULT_DENSITY: f64 = 1000.0;

/// An output coordinate system as the webview sends it (a coordinate system feature's
/// frame: origin and two axes).
#[derive(Deserialize, Clone, Copy, Debug)]
pub struct FrameArg {
    pub origin: P3,
    pub x: P3,
    pub y: P3,
}

/// The Mass Properties dialog's settings, for `engine_mass_props` and `asm_mass`. Every
/// field is optional: none gives the standard integration in the model's coordinates.
#[derive(Deserialize, Default, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct MassOptions {
    /// A part's density in kg/m³ (its material's, or the dialog's custom density).
    pub density: Option<f64>,
    /// Material densities by name (kg/m³), for the parts of an assembly.
    pub densities: HashMap<String, f64>,
    /// Accuracy Level: the relative error bound of the adaptive integration; none: standard.
    pub accuracy: Option<f64>,
    /// Report coordinate values relative to this coordinate system; none: the model's.
    pub frame: Option<FrameArg>,
    /// The document's own Override Mass Properties (the part's, or the assembly's).
    #[serde(rename = "override")]
    pub overrides: Option<MassOverride>,
    /// An overridden mass scales the moments of inertia (🔍 SOLIDWORKS; default on).
    pub scale_inertia: Option<bool>,
    /// Include hidden bodies/components (assemblies; default on).
    pub include_hidden: Option<bool>,
    /// Selected items: component instance paths (assemblies); none: everything.
    pub selected: Vec<Vec<Id>>,
}

impl MassOptions {
    fn scale(&self) -> bool {
        self.scale_inertia.unwrap_or(true)
    }

    fn frame(&self) -> Result<Frame, String> {
        match &self.frame {
            None => Ok(Frame::WORLD),
            Some(f) => Frame::from_axes(f.origin, f.x, f.y).ok_or_else(|| "the output coordinate system has parallel axes".to_string()),
        }
    }
}

/// Unit-density mass properties at the dialog's accuracy.
pub fn props(k: &OcctKernel, body: &oc_kernel_occt::Body, accuracy: Option<f64>) -> Result<MassProps, String> {
    match accuracy {
        Some(eps) => k.mass_properties_within(body, eps),
        None => k.mass_properties(body),
    }
    .map_err(|e| e.to_string())
}

/// `Inertial` with an override's values (kg, mm, kg·mm²).
pub fn apply(i: &Inertial, o: Option<&MassOverride>, scale: bool) -> Inertial {
    match o {
        Some(o) => i.overridden(o.mass, o.center, o.inertia, scale),
        None => *i,
    }
}

/// A part document's density in kg/m³: its material's, else its Density property, else 1000.
pub fn part_density(doc: &PartDocument, densities: &HashMap<String, f64>) -> f64 {
    doc.material
        .as_ref()
        .and_then(|m| densities.get(m).copied())
        .or_else(|| doc.props.as_ref().and_then(|p| p.get("material.density")).and_then(Value::as_f64))
        .filter(|d| d.is_finite() && *d > 0.0)
        .unwrap_or(DEFAULT_DENSITY)
}

/// What the dialog shows of one body or several combined: mass, centre, tensors, principal
/// axes, the output coordinate system's values, and which values are overridden.
pub fn report(i: &Inertial, volume: f64, area: f64, o: Option<&MassOverride>, opts: &MassOptions) -> Result<Value, String> {
    let f = opts.frame()?;
    let inf = i.in_frame(&f);
    let p = i.principal();
    // The principal axes' components along the output coordinate system's axes.
    let axes = p.axes.map(|a| [f.x, f.y, f.z].map(|r| r[0] * a[0] + r[1] * a[1] + r[2] * a[2]));
    let flag = |x: bool| o.is_some_and(|_| x);
    Ok(json!({
        "mass": i.mass,
        "volume": volume,
        "area": area,
        "density": if volume > 0.0 { i.mass / (volume * PER_MM3) } else { 0.0 },
        "center": i.center,
        "inertia": i.inertia,
        "principal": { "moments": p.moments, "axes": p.axes },
        "frame": { "center": inf.center, "atCenter": inf.at_center, "atOrigin": inf.at_origin, "axes": axes },
        "overridden": {
            "mass": flag(o.is_some_and(|o| o.mass.is_some())),
            "center": flag(o.is_some_and(|o| o.center.is_some())),
            "inertia": flag(o.is_some_and(|o| o.inertia.is_some())),
        },
        "accuracy": opts.accuracy,
    }))
}

/// A part's mass properties (`engine_mass_props`): the earlier reply's `volume`, `area` and
/// `centerOfMass` (the volume's centroid, unit density), plus [`report`]'s values.
pub fn part(k: &OcctKernel, body: &oc_kernel_occt::Body, opts: &MassOptions) -> Reply {
    let t0 = Instant::now();
    let m = props(k, body, opts.accuracy)?;
    let density = opts.density.filter(|d| d.is_finite() && *d > 0.0).unwrap_or(DEFAULT_DENSITY);
    let o = opts.overrides.as_ref().filter(|o| !o.is_empty());
    let i = apply(&Inertial::from_props(&m, density * PER_MM3), o, opts.scale());
    let mut r = report(&i, m.volume, m.area, o, opts)?;
    r["centerOfMass"] = json!(m.center);
    r["timeMs"] = json!(t0.elapsed().as_secs_f64() * 1e3);
    Ok(r)
}

/// Under one of the selected instance paths (none selected: everything).
fn selected(path: &[Id], sel: &[Vec<Id>]) -> bool {
    sel.is_empty() || sel.iter().any(|s| path.len() >= s.len() && path[..s.len()] == **s)
}

/// An assembly's mass properties (`asm_mass`) over the last build: each distinct part
/// integrated once with its density and its own overrides, each occurrence placed, the
/// included ones (Selected items, Include hidden bodies/components) combined, then the
/// assembly's own overrides. Suppressed components are not occurrences. `occurrences` keeps
/// the earlier reply's fields (unit-density volume, area and centroid at the placement);
/// `read` and `regenerated` say what resolving lightweight parts took (G3c).
pub fn assembly(a: &mut Assembler<OcctKernel>, b: &Built, quality: f64, opts: &MassOptions) -> Reply {
    let t0 = Instant::now();
    // Lightweight parts resolved at once (G3a; on host workers in the browser, W1b).
    let hashes: Vec<String> = b.occurrences.iter().map(|o| o.part.clone()).collect();
    a.resolve_many(&hashes, quality);
    struct PartMass {
        unit: MassProps,
        inertial: Inertial,
        material: Option<String>,
        overridden: bool,
    }
    let mut parts: HashMap<String, Option<PartMass>> = HashMap::new();
    let mut out = vec![];
    let mut included = vec![];
    let (mut volume, mut area) = (0.0, 0.0);
    let mut overridden: Vec<String> = vec![];
    let include_hidden = opts.include_hidden.unwrap_or(true);
    for o in &b.occurrences {
        if !parts.contains_key(&o.part) {
            let v = if a.resolve(&o.part, quality) {
                let p = &a.parts[&o.part];
                let doc = p.doc.clone();
                match p.live.as_ref().and_then(|l| l.shape.clone()) {
                    Some(shape) => {
                        let unit = props(a.regen.kernel(), &shape.body, opts.accuracy)?;
                        let density = doc.as_deref().map_or(DEFAULT_DENSITY, |d| part_density(d, &opts.densities));
                        let ov = doc.as_deref().and_then(|d| d.mass_override.as_deref()).filter(|o| !o.is_empty());
                        let inertial = apply(&Inertial::from_props(&unit, density * PER_MM3), ov, opts.scale());
                        Some(PartMass { unit, inertial, material: doc.as_deref().and_then(|d| d.material.clone()), overridden: ov.is_some() })
                    }
                    None => None,
                }
            } else {
                None
            };
            parts.insert(o.part.clone(), v);
        }
        let Some(p) = &parts[&o.part] else { continue };
        let name = &a.parts[&o.part].name;
        let placed = p.inertial.placed(&oc_asm::evaluate::kernel_transform(&o.world));
        let inc = (include_hidden || !o.hidden) && selected(&o.path, &opts.selected);
        if inc {
            included.push(placed);
            volume += p.unit.volume;
            area += p.unit.area;
            if p.overridden && !overridden.contains(name) {
                overridden.push(name.clone());
            }
        }
        out.push(json!({
            "path": o.path, "part": o.part, "name": name, "material": p.material,
            "volume": p.unit.volume, "area": p.unit.area, "center": o.world.apply(p.unit.center),
            "mass": placed.mass, "massCenter": placed.center, "included": inc, "overridden": p.overridden,
        }));
    }
    let total = match Inertial::combine(included) {
        Some(i) => {
            let o = opts.overrides.as_ref().filter(|o| !o.is_empty());
            report(&apply(&i, o, opts.scale()), volume, area, o, opts)?
        }
        None => Value::Null,
    };
    Ok(json!({
        "occurrences": out,
        "total": total,
        "overriddenParts": overridden,
        "read": a.stats.read,
        "regenerated": a.stats.regenerated,
        "timeMs": t0.elapsed().as_secs_f64() * 1e3,
    }))
}
