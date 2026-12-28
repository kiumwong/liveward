// Bound as GENERATIONS and not used by any route yet (#245). It ships on its own
// because adding a Durable Object class limits how far back a release can be
// rolled back. It answers nothing, stores nothing and logs nothing.
export class GenerationObject {
  fetch() {
    return new Response(null, { status: 404 });
  }
}
