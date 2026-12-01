import { NextResponse } from "next/server";
import { isAdminAuthed } from "@/lib/adminAuth";
import { prisma } from "@/lib/db";
import { renderCargoDeclarationHtml } from "@/lib/documents/cargoDeclaration";
import { cargoInvoicePdfOptions } from "@/lib/documents/templates";
import { htmlToPdf } from "@/lib/documents/pdf";

export const maxDuration = 30;

/**
 * Customs declaration for a cargo booking (the client's "Nature of goods
 * declaration" form). Admin only: it holds personal details and a signature.
 * `?preview=1` returns HTML for the admin preview pane.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    if (!(await isAdminAuthed())) {
      return new NextResponse(
        "Unauthorized — sign in to Admin first, then open the declaration again.",
        { status: 401 },
      );
    }

    const { id } = await context.params;
    const row = await prisma.cargoSubmission.findUnique({
      where: { id },
      include: {
        flight: {
          select: {
            airline: true,
            flightNumber: true,
            origin: true,
            destination: true,
            departureAt: true,
            arrivalAt: true,
          },
        },
      },
    });
    if (!row) {
      return new NextResponse("Cargo booking not found", { status: 404 });
    }

    const html = renderCargoDeclarationHtml(row);
    const url = new URL(request.url);
    const isPreview = url.searchParams.has("preview");
    const isDownload = url.searchParams.get("download") === "1";
    const privateHeaders = { "Cache-Control": "private, no-store" };

    if (isPreview && !isDownload) {
      return new NextResponse(html, {
        headers: { ...privateHeaders, "Content-Type": "text/html; charset=utf-8" },
      });
    }

    try {
      const pdf = await htmlToPdf(html, cargoInvoicePdfOptions());
      return new NextResponse(new Uint8Array(pdf), {
        headers: {
          ...privateHeaders,
          "Content-Type": "application/pdf",
          "Content-Disposition": `${isDownload ? "attachment" : "inline"}; filename="Cargo-Declaration-${row.parcelNumber}.pdf"`,
        },
      });
    } catch (pdfError) {
      console.error("cargo declaration PDF failed; serving HTML", pdfError);
      return new NextResponse(html, {
        headers: { ...privateHeaders, "Content-Type": "text/html; charset=utf-8" },
      });
    }
  } catch (error) {
    console.error("cargo declaration document failed", error);
    return new NextResponse("Could not render the cargo declaration", { status: 500 });
  }
}
