//! cadmpeg's readers and writers by its names for the formats. They are named
//! here and not taken from its registry, which has every reader and writer it
//! was built with in one table: a module of one would have both, and the reader
//! and writer of cadmpeg's own JSON besides, which come to most of its size.

#[cfg(feature = "writes")]
use cadmpeg_ir::codec::write::Encoder;
#[cfg(feature = "reads")]
use cadmpeg_ir::codec::Codec;

#[cfg(feature = "reads")]
pub fn reader(name: &str) -> Option<Box<dyn Codec>> {
    Some(match name {
        #[cfg(feature = "fcstd")]
        "fcstd" => Box::new(cadmpeg_codec_freecad::FcstdCodec),
        #[cfg(feature = "f3d")]
        "f3d" => Box::new(cadmpeg_codec_f3d::F3dCodec),
        #[cfg(feature = "inventor")]
        "inventor" => Box::new(cadmpeg_codec_inventor::InventorCodec),
        #[cfg(feature = "solidedge")]
        "solidedge" => Box::new(cadmpeg_codec_solidedge::SolidEdgeCodec),
        #[cfg(feature = "ironcad")]
        "ironcad" => Box::new(cadmpeg_codec_ironcad::IronCadCodec),
        #[cfg(feature = "sldprt")]
        "sldprt" => Box::new(cadmpeg_codec_sldprt::SldprtCodec),
        #[cfg(feature = "catia")]
        "catia" => Box::new(cadmpeg_codec_catia::CatiaCodec),
        #[cfg(feature = "creo")]
        "creo" => Box::new(cadmpeg_codec_creo::CreoCodec),
        #[cfg(feature = "nx")]
        "nx" => Box::new(cadmpeg_codec_nx::NxCodec),
        #[cfg(feature = "rhino")]
        "rhino" => Box::new(cadmpeg_codec_rhino::RhinoCodec),
        #[cfg(feature = "iges")]
        "iges" => Box::new(cadmpeg_codec_iges::IgesCodec),
        #[cfg(feature = "sat")]
        "sat" => Box::new(cadmpeg_codec_sat::SatCodec),
        #[cfg(feature = "pvz")]
        "pvz" => Box::new(cadmpeg_codec_pvz::PvzCodec),
        #[cfg(feature = "edrawings")]
        "edrawings" => Box::new(cadmpeg_codec_edrawings::EdrawingsCodec),
        #[cfg(feature = "alibre")]
        "alibre" => Box::new(cadmpeg_codec_alibre::AlibreCodec),
        #[cfg(feature = "usd")]
        "usd" => Box::new(cadmpeg_codec_usd::UsdCodec),
        #[cfg(feature = "solidcraft")]
        "solidcraft" => Box::new(cadmpeg_codec_solidcraft::SolidcraftCodec),
        #[cfg(feature = "shapr3d")]
        "shapr3d" => Box::new(cadmpeg_codec_shapr3d::Shapr3dCodec),
        #[cfg(feature = "vwx")]
        "vwx" => Box::new(cadmpeg_codec_vwx::VwxCodec),
        #[cfg(feature = "skp")]
        "skp" => Box::new(cadmpeg_codec_skp::SkpCodec),
        #[cfg(feature = "prc")]
        "prc" => Box::new(cadmpeg_codec_prc::PrcCodec),
        #[cfg(feature = "rvt")]
        "rvt" => Box::new(cadmpeg_codec_rvt::RvtCodec),
        #[cfg(feature = "dwg")]
        "dwg" => Box::new(cadmpeg_codec_dwg::DwgCodec),
        #[cfg(feature = "zw3d")]
        "zw3d" => Box::new(cadmpeg_codec_zw3d::Zw3dCodec),
        #[cfg(feature = "xt")]
        "xt" => Box::new(cadmpeg_codec_xt::XtCodec),
        #[cfg(feature = "3dxml")]
        "3dxml" => Box::new(cadmpeg_codec_3dxml::ThreeDxmlCodec),
        #[cfg(feature = "jt")]
        "jt" => Box::new(cadmpeg_codec_jt::JtCodec),
        #[cfg(feature = "step")]
        "step" => Box::new(cadmpeg_codec_step::StepCodec::default()),
        #[cfg(feature = "onshape")]
        "onshape" => Box::new(cadmpeg_codec_onshape::OnshapeCodec::new(|ctx, view| {
            // (It has its parts as STEP files.)
            let step = cadmpeg_codec_step::StepCodec::default();
            let token = Codec::native_token(&step);
            cadmpeg_ir::codec::CodecBackend::decode_impl(&step, ctx, token, view)
        })),
        _ => return None,
    })
}

/// `ir` is what will be written, `title` what it is called, and `now` the time in
/// seconds since 1970.
#[cfg(feature = "writes")]
pub fn writer(name: &str, ir: &cadmpeg_ir::CadIr, title: &str, now: u64) -> Option<Box<dyn Encoder>> {
    #[cfg(not(feature = "step"))]
    let _ = (ir, title, now);
    Some(match name {
        #[cfg(feature = "fcstd")]
        "fcstd" => Box::new(cadmpeg_codec_freecad::FcstdCodec),
        #[cfg(feature = "f3d")]
        "f3d" => Box::new(cadmpeg_codec_f3d::F3dCodec),
        #[cfg(feature = "sldprt")]
        "sldprt" => Box::new(cadmpeg_codec_sldprt::SldprtCodec),
        #[cfg(feature = "rhino")]
        "rhino" => Box::new(cadmpeg_codec_rhino::RhinoCodec),
        #[cfg(feature = "iges")]
        "iges" => Box::new(cadmpeg_codec_iges::IgesCodec),
        #[cfg(feature = "usd")]
        "usd" => Box::new(cadmpeg_codec_usd::UsdCodec),
        #[cfg(feature = "xt")]
        "xt" => Box::new(cadmpeg_codec_xt::XtCodec),
        #[cfg(feature = "step")]
        "step" => Box::new(step_writer(ir, title, Some(now))),
        #[cfg(feature = "solidcraft")]
        "solidcraft" => Box::new(cadmpeg_codec_solidcraft::SolidcraftEncoder::with_step_exporter(as_step)),
        _ => return None,
    })
}

/// STEP's, which is told that the first of a solid's shells is the outer one, as
/// solid.rs has them.
#[cfg(all(feature = "writes", feature = "step"))]
fn step_writer(ir: &cadmpeg_ir::CadIr, title: &str, now: Option<u64>) -> cadmpeg_codec_step::StepCodec {
    use cadmpeg_codec_step::{RegionShells, ShellRoles, StepCodec, StepWriteOptions};
    let regions = ir.geometry.regions.iter().map(|region| (region, region.stated_shells().cloned().collect::<Vec<_>>()));
    let region_shells = regions
        .filter(|(_, shells)| shells.len() > 1)
        .map(|(region, shells)| RegionShells { region: region.id.clone(), roles: ShellRoles::Solids(vec![shells]) })
        .collect();
    let options = StepWriteOptions {
        product_name: title.to_owned(),
        timestamp: now.map(written),
        originating_system: "unc".to_owned(),
        region_shells,
        ..StepWriteOptions::default()
    };
    StepCodec { options }
}

/// A time in seconds since 1970 as STEP writes it.
#[cfg(all(feature = "writes", feature = "step"))]
fn written(now: u64) -> String {
    let (mut days, time) = (now / 86400, now % 86400);
    let mut year = 1970;
    let leap = |year: u64| (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;
    while days >= 365 + u64::from(leap(year)) {
        days -= 365 + u64::from(leap(year));
        year += 1;
    }
    let lengths = [31, 28 + u64::from(leap(year)), 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    let mut month = 0;
    while days >= lengths[month] {
        days -= lengths[month];
        month += 1;
    }
    format!("{year:04}-{:02}-{:02}T{:02}:{:02}:{:02}", month + 1, days + 1, time / 3600, time / 60 % 60, time % 60)
}

/// SolidCraft keeps its shapes as STEP.
#[cfg(all(feature = "writes", feature = "solidcraft"))]
fn as_step(ir: &cadmpeg_ir::CadIr) -> Result<Vec<u8>, cadmpeg_core::CodecError> {
    let failed = |why: String| cadmpeg_core::CodecError::NotImplemented(why);
    let plan = step_writer(ir, "", None).plan(cadmpeg_ir::codec::write::EncodeInput::new(ir, None)).map_err(|error| failed(error.to_string()))?;
    if let Some(loss) = plan.report().losses.iter().find(|loss| loss.severity >= cadmpeg_ir::report::Severity::Error) {
        return Err(failed(loss.message.clone()));
    }
    let mut out = Vec::new();
    plan.write_to(&mut out).map_err(|error| failed(error.to_string()))?;
    Ok(out)
}
