interface Env {
  API: {
    fetch(request: Request): Promise<Response>;
  };
}

export async function onRequest(context: { request: Request; env: Env }): Promise<Response> {
  return context.env.API.fetch(context.request);
}
