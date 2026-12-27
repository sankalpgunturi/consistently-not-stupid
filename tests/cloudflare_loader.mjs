export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'cloudflare:workers') {
    return {
      shortCircuit: true,
      url: new URL('./cloudflare_durable_object.mjs', import.meta.url).href,
    };
  }
  return nextResolve(specifier, context);
}
