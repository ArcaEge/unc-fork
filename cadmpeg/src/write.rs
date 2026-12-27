//! Writes a design with one of cadmpeg's writers.

use cadmpeg_ir::codec::write::target::TargetRequest;
use cadmpeg_ir::codec::write::EncodeInput;
use serde_json::json;

use crate::solid::{document, About};

/// `target` is cadmpeg's name for a format, with a dialect of it after a colon
/// where it isn't the usual one. Gives the file and, as JSON, what it lacks; or
/// no file, and why, with which body it was that couldn't be written.
pub fn file(target: &str, about: &str, numbers: &[f64], now: u64) -> Result<(Vec<u8>, String), String> {
    let about: About = serde_json::from_str(about).map_err(|error| error.to_string())?;
    #[cfg_attr(not(any(feature = "fcstd", feature = "rhino")), allow(unused_mut))]
    let (mut ir, starts) = document(&about, numbers)?;
    let name = target.split(':').next().unwrap_or(target);
    // (Rhino's writer makes any that are missing itself.)
    #[cfg(any(feature = "fcstd", feature = "rhino"))]
    if matches!(name, "fcstd" | "rhino") {
        let wrong = crate::images::add(&mut ir)?;
        if name == "fcstd" && !wrong.is_empty() {
            let losses: Vec<_> = wrong.iter().map(|message| json!({ "severity": "error", "message": message, "body": starts.body_in(message) })).collect();
            return Ok((Vec::new(), json!(losses).to_string()));
        }
    }
    let encoder = crate::formats::writer(name, &ir, &about.name, now).ok_or("this module has no writer for it")?;
    let mut input = EncodeInput::new(&ir, None);
    if target != name {
        input = input.with_target(TargetRequest::Explicit(target));
    }
    let mut out = Vec::new();
    let written = encoder.plan(input).and_then(|plan| {
        let losses: Vec<_> = plan.report().losses.iter().map(|loss| (loss.severity.to_string(), loss.message.clone())).collect();
        plan.write_to(&mut out)?;
        Ok(losses)
    });
    #[cfg(feature = "step")]
    if name == "step" {
        out = without_spaces(out);
    }
    let losses = match written {
        // (There can be one for each face. The worst say more.)
        Ok(mut losses) => {
            losses.sort_by_key(|(severity, _)| severity != "error");
            losses.truncate(1000);
            losses
        }
        Err(why) => {
            out.clear();
            vec![("error".into(), why.to_string())]
        }
    };
    let losses: Vec<_> = losses.iter().map(|(severity, message)| json!({ "severity": severity, "message": message, "body": starts.body_in(message) })).collect();
    Ok((out, json!(losses).to_string()))
}

/// A STEP file without the spaces round the = of each of its records, of which
/// there can be millions.
#[cfg(feature = "step")]
fn without_spaces(text: Vec<u8>) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len());
    for line in text.split_inclusive(|byte| *byte == b'\n') {
        let number = line.iter().skip(1).take_while(|byte| byte.is_ascii_digit()).count() + 1;
        match line.get(number..number + 3) {
            Some(b" = ") if line[0] == b'#' => {
                out.extend_from_slice(&line[..number]);
                out.push(b'=');
                out.extend_from_slice(&line[number + 3..]);
            }
            _ => out.extend_from_slice(line),
        }
    }
    out
}
