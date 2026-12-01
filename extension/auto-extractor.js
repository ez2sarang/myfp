// This must be a function reference: Chrome serializes its body at injection time.
// Pass the recognized shop identifier as its second argument to enforce paid completion.
export { extractOrder as detectCompletedOrder } from "./extract-order.js";
