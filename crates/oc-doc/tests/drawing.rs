//! Drawing documents (OVERHAUL_PLAN H2a): lossless load and save, the header, validation.
//! The fixture is also read by `src/drawing/doc.test.ts`, so both languages agree on it.
use oc_doc::*;

fn fixture() -> String {
    std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/drawing-v1.ocdrw.json")).unwrap()
}

#[test]
fn a_drawing_round_trips_losslessly() {
    let text = fixture();
    let loaded = load_drawing(&text).unwrap();
    assert_eq!(loaded.source_version, 1);
    let d = &loaded.doc;
    assert!(d.validate().is_empty(), "{:?}", d.validate());
    let s = &d.sheets[0];
    assert_eq!((s.size.width, s.size.height, s.projection), (420.0, 297.0, Projection::First));
    assert_eq!(s.views.len(), 3);
    assert!(matches!(s.views[1].kind, ViewKind::Projected { side: Side::Below, .. }));
    assert_eq!(s.views[2].style, Some(ViewStyle::HiddenLinesVisible));
    // Every view shows the part, the projected ones through their parent.
    assert!(s.views.iter().all(|v| d.model_of(v).is_some_and(|m| m.id == *"m1")));
    // Saved as the current version, otherwise as it was.
    let saved = save_drawing(d).unwrap();
    let mut v: serde_json::Value = serde_json::from_str(&text).unwrap();
    v["version"] = DRW_CURRENT_VERSION.into();
    assert_eq!(canonicalize_json(&saved).unwrap(), canonicalize_json(&v.to_string()).unwrap());
    assert_eq!(load_drawing(&saved).unwrap().doc, *d);
}

/// Version 2 (H2b): the new orientations and sides, in the fixture both languages read.
#[test]
fn version_2_has_pictorial_and_diagonal_views() {
    let text = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/drawing-v2.ocdrw.json")).unwrap();
    let loaded = load_drawing(&text).unwrap();
    let d = &loaded.doc;
    assert_eq!((loaded.source_version, d.sheets.len()), (2, 2));
    assert!(d.validate().is_empty(), "{:?}", d.validate());
    assert!(matches!(d.view("v2").unwrap().kind, ViewKind::Projected { side: Side::AboveRight, .. }));
    assert!(matches!(d.view("v3").unwrap().kind, ViewKind::Model { orientation: Orientation::Trimetric, .. }));
    assert_eq!(canonicalize_json(&save_drawing(d).unwrap()).unwrap(), canonicalize_json(&text).unwrap());
}

#[test]
fn only_drawings_load_as_drawings() {
    let asm = save_assembly(&AssemblyDocument::new("a", UnitSystem::Mmgs)).unwrap();
    assert!(matches!(load_drawing(&asm), Err(LoadError::NotADrawing(_))));
    assert!(matches!(load_assembly(&fixture()), Err(LoadError::NotAnAssembly(_))));
    let mut v: serde_json::Value = serde_json::from_str(&fixture()).unwrap();
    v["version"] = 3.into();
    assert!(matches!(load_drawing(&v.to_string()), Err(LoadError::Migration(_))), "a newer drawing is refused");
    // A field this schema does not know is not dropped silently.
    let mut v: serde_json::Value = serde_json::from_str(&fixture()).unwrap();
    v["sheets"][0]["views"][0]["future"] = true.into();
    assert!(matches!(load_drawing(&v.to_string()), Err(LoadError::Lossy { .. })));
    assert!(DRW_MIGRATIONS.check().is_ok());
}

#[test]
fn validation_finds_broken_references() {
    let mut d = load_drawing(&fixture()).unwrap().doc;
    let s = &mut d.sheets[0];
    s.scale = [0.0, 1.0];
    if let ViewKind::Projected { parent, .. } = &mut s.views[1].kind {
        *parent = Id::new("nowhere");
    }
    s.views[2].id = Id::new("v1");
    let issues = d.validate();
    assert!(issues.iter().any(|m| m.contains("invalid scale")), "{issues:?}");
    assert!(issues.iter().any(|m| m.contains("projected from nowhere")), "{issues:?}");
    assert!(issues.iter().any(|m| m.contains("view id v1 is used twice")), "{issues:?}");
    let mut d = load_drawing(&fixture()).unwrap().doc;
    d.models.clear();
    assert!(d.validate().iter().any(|m| m.contains("missing model m1")));
}
