import test from "node:test";
import assert from "node:assert/strict";
import { failFromUnknown, FormValidationError } from "@/lib/forms/formAction";

/** Shaped like Prisma's runtime errors (name + code), without loading Prisma. */
function prismaError(name: string, message: string, code?: string) {
  const error = new Error(message) as Error & { code?: string };
  error.name = name;
  if (code) error.code = code;
  return error;
}

test("a transaction timeout reads as plain words, not Prisma internals", () => {
  const original = console.error;
  console.error = () => {};
  try {
    const result = failFromUnknown(
      prismaError(
        "PrismaClientKnownRequestError",
        "Invalid `prisma.$executeRaw()` invocation: Transaction API error: A query cannot be executed on an expired transaction.",
        "P2028",
      ),
      "Failed to update booking",
    );
    assert.equal(result.ok, false);
    assert.equal(
      result.error,
      "Failed to update booking: the database took too long to respond. Nothing was changed — please try again.",
    );
    assert.doesNotMatch(result.error ?? "", /prisma|\$executeRaw|invocation/i);
  } finally {
    console.error = original;
  }
});

test("other database errors are hidden behind a generic message", () => {
  const original = console.error;
  console.error = () => {};
  try {
    const result = failFromUnknown(
      prismaError("PrismaClientUnknownRequestError", "Invalid `prisma.booking.update()` invocation: …"),
      "Could not save settings",
    );
    assert.match(result.error ?? "", /^Could not save settings: a database error occurred/);
    assert.doesNotMatch(result.error ?? "", /prisma|invocation/i);
  } finally {
    console.error = original;
  }
});

test("our own business-rule errors still reach the user unchanged", () => {
  assert.equal(
    failFromUnknown(new Error("Reactivate this booking before changing passengers"), "x").error,
    "Reactivate this booking before changing passengers",
  );
  const v = failFromUnknown(new FormValidationError("Fix the infant", { dob: "Too old" }), "x");
  assert.deepEqual(v, { ok: false, error: "Fix the infant", fieldErrors: { dob: "Too old" } });
  assert.equal(failFromUnknown("weird", "Fallback").error, "Fallback");
});
