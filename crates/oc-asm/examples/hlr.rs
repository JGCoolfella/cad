//! Times exact hidden-line removal of an assembly's drawing views (OVERHAUL_PLAN H2b):
//!
//! `cargo run --release -p oc-asm --example hlr -- <file.ocasm> [occurrences] [view] [workers]`
//!
//! The first `occurrences` parts (0: all), seen from `front`, `top`, `right` or `isometric`,
//! in groups on `workers` threads (0: the default) or, with `one`, in one kernel call. Prints
//! `HLR {...}`.
use oc_asm::evaluate::kernel_transform;
use oc_asm::{Assembler, Disk, Options};
use oc_doc::container::Container;
use oc_kernel::{HlrItem, HlrView, Kernel};
use oc_kernel_occt::OcctKernel;
use std::path::PathBuf;
use std::time::Instant;

fn main() {
    let mut args = std::env::args().skip(1);
    let file = PathBuf::from(args.next().expect("an .ocasm file"));
    let count: usize = args.next().map_or(0, |s| s.parse().expect("occurrences"));
    let view = args.next().unwrap_or_else(|| "front".into());
    let workers = args.next().unwrap_or_else(|| "0".into());
    let (s3, s2) = (1.0 / 3f64.sqrt(), 1.0 / 2f64.sqrt());
    let (dir, x) = match view.as_str() {
        "front" => ([0.0, 0.0, 1.0], [1.0, 0.0, 0.0]),
        "top" => ([0.0, 1.0, 0.0], [1.0, 0.0, 0.0]),
        "right" => ([1.0, 0.0, 0.0], [0.0, 0.0, -1.0]),
        "isometric" => ([s3, s3, s3], [s2, 0.0, -s2]),
        v => panic!("no view {v}"),
    };
    let c = Container::from_bytes(&std::fs::read(&file).expect("read")).expect("container");
    let doc = oc_doc::load_assembly(c.document().expect("document")).expect("assembly").doc;
    let mut a = Assembler::new(OcctKernel::default());
    let t = Instant::now();
    let opts = Options { quality: 3.0, lightweight: false, search: vec![] };
    let built = a.build(&doc, file.parent().unwrap(), &Disk, &opts);
    let n = if count == 0 { built.occurrences.len() } else { count.min(built.occurrences.len()) };
    let (mut bodies, mut items) = (vec![], vec![]);
    let mut known = std::collections::HashMap::new();
    for o in &built.occurrences[..n] {
        assert!(a.resolve(&o.part, 3.0), "{}", o.part);
        let s = a.parts[&o.part].live.as_ref().and_then(|l| l.shape.clone()).expect("body");
        let b = *known.entry(o.part.clone()).or_insert_with(|| {
            bodies.push(s.body.clone());
            bodies.len() - 1
        });
        items.push((b, kernel_transform(&o.world)));
    }
    let build_ms = t.elapsed().as_secs_f64() * 1e3;
    let k = a.regen.kernel();
    let v = HlrView { origin: [0.0; 3], dir, x, exact: true, deflection: 0.05, angular: 0.05 };
    let t = Instant::now();
    let h = if workers == "one" {
        let items: Vec<HlrItem<'_, _>> = items.iter().map(|(b, t)| HlrItem { body: &bodies[*b], placement: *t }).collect();
        k.hidden_lines(&items, &v)
    } else {
        oc_asm::hlr::hidden_lines(k, &bodies, &items, &v, workers.parse().expect("workers"))
    }
    .expect("hidden lines");
    let ms = t.elapsed().as_secs_f64() * 1e3;
    if std::env::var("HLR_DUMP").is_ok() {
        for e in &h.edges {
            println!("{} {:?} {:?} {} {:.4} {:.3?}", e.item, e.source, e.class, e.visible, e.length, e.points[0]);
        }
    }
    let lengths = [true, false].map(|v| h.edges.iter().filter(|e| e.visible == v).map(|e| e.length).sum::<f64>());
    let visible = h.edges.iter().filter(|e| e.visible).count();
    println!("HLR {{\"occurrences\":{n},\"view\":\"{view}\",\"workers\":\"{workers}\",\"build_ms\":{build_ms:.0},\"ms\":{ms:.1},\"pieces\":{},\"visible\":{visible},\"lengths\":{lengths:?}}}", h.edges.len());
}
