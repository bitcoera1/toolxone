(function () {
    "use strict";

    const schema = Object.freeze({
        version: "1.0.0",
        meta: {
            basic: {
                title: "Split PDF Files Online | ToolXone",
                description: "Split every PDF page into a separate file or extract selected pages and ranges in your browser with ToolXone.",
                keywords: ["split PDF", "extract PDF pages", "split PDF pages", "PDF page extractor", "split PDF online"]
            },
            canonical: { href: "https://www.toolxone.com/split-pdf.html" },
            robots: { content: "index,follow" },
            application: { name: "ToolXone Split PDF" },
            mobile: { appleTitle: "Split PDF", themeColor: "#0f172a" },
            openGraph: {
                title: "Split PDF Files Online | ToolXone",
                description: "Split PDF pages or extract selected ranges locally in your browser.",
                type: "website", url: "https://www.toolxone.com/split-pdf.html",
                image: "https://www.toolxone.com/images/split-pdf.png",
                imageWidth: 1536, imageHeight: 1024,
                imageAlt: "PDF pages separated into individual documents"
            },
            twitter: {
                card: "summary_large_image", site: "@ToolXone",
                title: "Split PDF Files Online | ToolXone",
                description: "Create separate PDFs from every page or selected page ranges.",
                image: "https://www.toolxone.com/images/split-pdf.png",
                imageAlt: "PDF pages separated into individual documents"
            }
        },
        schema: {
            organization: { name: "ToolXone", url: "https://www.toolxone.com", logo: undefined, description: undefined, email: undefined, sameAs: undefined },
            webpage: {
                name: "Split PDF", url: "https://www.toolxone.com/split-pdf.html",
                description: "Split every page into a separate PDF or extract selected PDF pages and ranges in the browser.",
                isPartOf: undefined, breadcrumb: undefined
            },
            application: { name: "ToolXone Split PDF", applicationCategory: "UtilitiesApplication" },
            breadcrumbs: [
                { name: "Home", url: "https://www.toolxone.com/" },
                { name: "PDF Tools", url: "https://www.toolxone.com/pdf-tools.html" },
                { name: "Split PDF", url: "https://www.toolxone.com/split-pdf.html" }
            ],
            get faq() {
                const entries = window.ToolXoneContentRegistry && window.ToolXoneContentRegistry.get("faq", "split-pdf");
                return Array.isArray(entries) ? entries : [];
            }
        }
    });

    ToolXoneSchemaRegistry.register("SplitPDF", schema);
})();
