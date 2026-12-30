//! cadmpeg's readers by its names for the formats. They are named here and not
//! taken from its registry, which has every reader and writer it was built with
//! in one table: a module of one would have both, and the reader and writer of
//! cadmpeg's own JSON besides, which come to most of its size.

use cadmpeg_ir::codec::Codec;

pub fn reader(name: &str) -> Option<Box<dyn Codec>> {
    Some(match name {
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
