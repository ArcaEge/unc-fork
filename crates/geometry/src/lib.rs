//! The geometry every format shares: surfaces, meshing a face from its exact
//! surface and loops, bodies from triangles, exact parts, and measuring.
//! Nothing here knows a file format.

#![allow(static_mut_refs)]
#![allow(clippy::too_many_arguments)]

pub mod bodies;
pub mod clearance;
pub mod earcut;
pub mod faces;
pub mod js;
pub mod measure;
pub mod mesh;
pub mod nearest;
pub mod part;
pub mod round;
pub mod surfaces;
pub mod winding;

pub use js::{hypot, hypot3, jmax, jmin, or, truthy, V3};
pub use surfaces::{drop_surface, grid, grid_cells, grid_from, grid_normal_of, offset_surface, spline, spline_from, spline_setup, spline_steps, surface_count};
pub use winding::{pieces_for, turning, TURN};
