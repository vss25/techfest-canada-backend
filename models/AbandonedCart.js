import mongoose from "mongoose";

/* A ticket checkout somebody started on the website (Dec 16 2026, the owner: "I want the abandoned cart session
   saved especially when someone adds their email or contact details"). One row per browser cart id: the website's
   ticket panel saves it as the buyer picks tickets and types (POST /api/orders/cart, routes/abandonedCarts.js;
   rules in services/abandonedCarts.js). A cart whose order is paid is marked `converted`, so Admin › Sales ›
   Abandoned carts lists only the ones that didn't buy.

   Private: MongoDB only, never Sanity. No card data ever comes here (Stripe's page takes the card). Rows are
   removed 180 days after the buyer last touched the cart (TTL on lastSeenAt). No email is sent from this data. */
export const ABANDONED_CART_TTL_DAYS = 180;

const person = new mongoose.Schema(
  {
    firstName: { type: String, default: "" },
    lastName: { type: String, default: "" },
    email: { type: String, default: "" },
    company: { type: String, default: "" },
    title: { type: String, default: "" },
    ticketTypeId: { type: String, default: "" },
  },
  { _id: false },
);

const line = new mongoose.Schema(
  {
    ticketTypeId: { type: String, required: true },
    // Read from the ticket type when the cart was saved (never from the browser).
    name: { type: String, default: "" },
    unitPriceCents: { type: Number, default: 0 },
    quantity: { type: Number, default: 1 },
  },
  { _id: false },
);

const abandonedCartSchema = new mongoose.Schema(
  {
    // Made by the browser (random, 16–64 of A–Z a–z 0–9 _ -). Not a person: a new one after each purchase.
    cartId: { type: String, required: true, unique: true },
    eventKey: { type: String, default: "", index: true },
    items: { type: [line], default: [] },
    // Tickets × list price, before any discount or tax. An estimate for staff, not what would be charged.
    valueCents: { type: Number, default: 0 },
    currency: { type: String, default: "CAD" },
    promoCode: { type: String, default: "" },
    // The buyer, as far as typed. An empty field never erases one saved earlier.
    booker: {
      name: { type: String, default: "" },
      email: { type: String, default: "" },
      phone: { type: String, default: "" },
      company: { type: String, default: "" },
    },
    attendees: { type: [person], default: [] },
    // True once there is an email or a phone number to follow up with.
    hasContact: { type: Boolean, default: false, index: true },
    // How the buyer found the site (the website's src_visit / src_first lines, lib/purchaseSource.js).
    srcVisit: { type: String, default: "" },
    srcFirst: { type: String, default: "" },
    // The furthest step reached: tickets (picked tickets) → details (typing who's coming) → payment (sent to pay).
    step: { type: String, enum: ["tickets", "details", "payment"], default: "tickets" },
    saves: { type: Number, default: 1 },
    // The website's number for the last save written (routes/abandonedCarts.js): an older save arriving late is ignored.
    clientSeq: { type: Number },
    userAgent: { type: String, default: "" }, // first 160 characters
    firstSeenAt: { type: Date, default: Date.now },
    lastSeenAt: { type: Date, default: Date.now },
    // The order the buyer submitted from this cart (still unpaid until `converted`).
    orderId: { type: String, default: "" },
    converted: { type: Boolean, default: false, index: true },
    convertedAt: { type: Date, default: null },
    // Staff's follow-up: new → contacted → closed.
    status: { type: String, enum: ["new", "contacted", "closed"], default: "new", index: true },
    statusBy: { type: String, default: "" },
    statusAt: { type: Date, default: null },
  },
  { timestamps: true },
);

abandonedCartSchema.index({ lastSeenAt: 1 }, { expireAfterSeconds: ABANDONED_CART_TTL_DAYS * 86400 });
abandonedCartSchema.index({ "booker.email": 1, eventKey: 1 });

export default mongoose.models.AbandonedCart || mongoose.model("AbandonedCart", abandonedCartSchema);
