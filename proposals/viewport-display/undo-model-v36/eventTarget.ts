export const events: CustomEvent[] = [];

export default {
  dispatchEvent(event: CustomEvent) {
    events.push(event);
  },
};
