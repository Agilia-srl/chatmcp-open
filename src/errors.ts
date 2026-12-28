/** A request that can't be done as asked, in words the agent can act on. */
export class Refusal extends Error {}

export const notFound = () => new Refusal("We couldn't find it. It may have been deleted.");
