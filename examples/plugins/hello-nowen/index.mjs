export default {
  actions: {
    hello: async ({ input }) => ({ text: `Hello ${input?.name || "Nowen"}!` }),
  },
};
