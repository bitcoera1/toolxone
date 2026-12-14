(function () {
    "use strict";
    const page = Object.freeze({
        version: "1.0.0",
        meta: {
            basic: {
                title: "Remove Pages from PDF Online | ToolXone",
                description: "Remove selected pages from a PDF in your browser. Review page thumbnails, choose pages or ranges, and download a revised PDF with ToolXone.",
                keywords: ["remove PDF pages", "delete pages from PDF", "remove pages from PDF online", "PDF page remover"]
            },
            canonical: { href: "https://www.toolxone.com/remove-pages-pdf.html" },
            robots: { content: "index,follow" },
            application: { name: "ToolXone Remove Pages PDF" },
            mobile: { appleTitle: "Remove Pages PDF", themeColor: "#0f172a" },
            openGraph: {
                title: "Remove Pages from PDF Online | ToolXone",
                description: "Select pages to remove from a PDF and save the remaining pages as a new document in your browser.",
                type: "website", url: "https://www.toolxone.com/remove-pages-pdf.html",
                image: "https://www.toolxone.com/images/remove-pages-pdf.png", imageWidth: 1536, imageHeight: 1024,
                imageAlt: "Selected pages being removed from a PDF document", siteName: "ToolXone", locale: "en_US"
            },
            twitter: {
                card: "summary_large_image", site: "@ToolXone",
                title: "Remove Pages from PDF | ToolXone",
                description: "Choose pages to remove and download a revised PDF.",
                image: "https://www.toolxone.com/images/remove-pages-pdf.png",
                imageAlt: "Selected pages being removed from a PDF document"
            }
        },
        schema: {
            organization: { name: "ToolXone", url: "https://www.toolxone.com" },
            webpage: { name: "Remove Pages PDF", url: "https://www.toolxone.com/remove-pages-pdf.html", description: "Select PDF pages to remove and create a revised PDF in the browser." },
            application: { name: "ToolXone Remove Pages PDF", applicationCategory: "UtilitiesApplication" },
            breadcrumbs: [
                { name: "Home", url: "https://www.toolxone.com/" },
                { name: "PDF Tools", url: "https://www.toolxone.com/pdf-tools.html" },
                { name: "Remove Pages PDF", url: "https://www.toolxone.com/remove-pages-pdf.html" }
            ],
            get faq() {
                const entries = window.ToolXoneContentRegistry && window.ToolXoneContentRegistry.get("faq", "remove-pages-pdf");
                return Array.isArray(entries) ? entries : [];
            }
        }
    });
    ToolXoneSchemaRegistry.register("RemovePagesPDF", page);
})();
