/*!
 * ==========================================================
 * ToolXone PDF Tools Schema
 * ----------------------------------------------------------
 * Page SEO configuration for the ToolXone PDF Tools Hub.
 *
 * Version : 1.0.0
 * Author  : ToolXone
 * ==========================================================
 */

(function () {

"use strict";

const PDFToolsSchema =
Object.freeze({

version:"1.0.0",

    meta: {

    basic: {

        title:
            "PDF Tools – Merge, Split, Remove Pages & Convert PDF | ToolXone",

        description:
            "Use ToolXone's free online PDF tools to merge and split PDFs, remove selected pages, convert PDF pages to images, and create PDFs from images.",

        keywords: [

            "PDF tools",

            "online PDF tools",

            "free PDF tools",

            "PDF converter",

            "PDF to image",

            "image to PDF",

            "PDF to JPG",

            "PDF to PNG",

            "PDF to WebP",

            "online PDF converter",

            "free PDF converter",

            "PDF utilities",

            "document tools",

            "merge PDF",

            "split PDF",

            "remove PDF pages",

            "extract PDF pages",

            "combine PDF files",

            "ToolXone"

        ]

    },

    canonical: {

        href:
            "https://www.toolxone.com/pdf-tools.html"

    },

    robots: {

        content:
            "index,follow"

    },

    application: {

        name:
            "ToolXone PDF Tools"

    },

    mobile: {

        appleTitle:
            "PDF Tools",

        themeColor:
            "#0f172a"

    },

    openGraph: {

        title:
                "PDF Tools – Merge, Split, Remove Pages and Convert | ToolXone",

        description:
                "Merge or split PDF files, remove selected pages, convert PDF pages to images and create PDFs from supported images with ToolXone.",

        type:
            "website",

        url:
            "https://www.toolxone.com/pdf-tools.html",

        image:
            "https://www.toolxone.com/images/toolxone-logo.jpg",

        imageWidth:
            797,

        imageHeight:
            335,

        imageAlt:
            "ToolXone PDF Tools - Free Online PDF Tools",

        siteName:
            "ToolXone",

        locale:
            "en_US"

    },

    twitter: {

        card:
            "summary_large_image",

        site:
            "@ToolXone",

        title:
                "PDF Tools - Merge, Split, Remove Pages and Convert | ToolXone",

        description:
                "Merge or split PDFs, remove selected pages, convert PDF pages to images, or turn supported images into PDFs with ToolXone.",

        image:
            "https://www.toolxone.com/images/toolxone-logo.jpg",

        imageAlt:
            "ToolXone PDF Tools - Free Online PDF Tools"

    }

},

    schema: {

        organization: {

            name:
                "ToolXone",

            url:
                "https://www.toolxone.com"

        },

        website: {

            name:
                "ToolXone",

            url:
                "https://www.toolxone.com"

        },

        webpage: {

            name:
                "PDF Tools",

            url:
                "https://www.toolxone.com/pdf-tools.html",

            description:
                "A collection of practical online PDF tools for merging, splitting and removing PDF pages, and converting between PDF documents and images."

        },

        application: {

            name:
                "ToolXone PDF Tools",

            applicationCategory:
                "UtilitiesApplication"

        },

        breadcrumbs: [

            {

                name:
                    "Home",

                url:
                    "https://www.toolxone.com/"

            },

            {

                name:
                    "PDF Tools",

                url:
                    "https://www.toolxone.com/pdf-tools.html"

            }

        ],

        get faq() {
            const entries = window.ToolXoneContentRegistry && window.ToolXoneContentRegistry.get("faq", "pdf-tools");
            return Array.isArray(entries) ? entries : [];
        }

    }

});


/* ==========================================================
   REGISTER PAGE
========================================================== */

ToolXoneSchemaRegistry.register(

    "PDFTools",

    PDFToolsSchema

);

})();
