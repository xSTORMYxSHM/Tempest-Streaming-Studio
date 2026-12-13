from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import BaseDocTemplate, Frame, PageTemplate, Paragraph, Spacer, Table, TableStyle


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "output" / "pdf" / "Tempest-Mainframe-Extension-Reviewer-Walkthrough.pdf"

INK = colors.HexColor("#05090E")
SURFACE = colors.HexColor("#09131B")
SURFACE_2 = colors.HexColor("#0D1B25")
CYAN = colors.HexColor("#54F2EB")
BLUE = colors.HexColor("#2684FF")
TEXT = colors.HexColor("#ECF9FF")
MUTED = colors.HexColor("#8BA4AF")
LINE = colors.HexColor("#24414B")
GREEN = colors.HexColor("#65E6B4")


def install_fonts():
    candidates = [
        (Path("C:/Windows/Fonts/arial.ttf"), Path("C:/Windows/Fonts/arialbd.ttf")),
        (Path("C:/Windows/Fonts/segoeui.ttf"), Path("C:/Windows/Fonts/segoeuib.ttf")),
    ]
    for regular, bold in candidates:
        if regular.exists() and bold.exists():
            pdfmetrics.registerFont(TTFont("Tempest", str(regular)))
            pdfmetrics.registerFont(TTFont("Tempest-Bold", str(bold)))
            return "Tempest", "Tempest-Bold"
    return "Helvetica", "Helvetica-Bold"


FONT, FONT_BOLD = install_fonts()


def draw_page(canvas, doc):
    canvas.saveState()
    canvas.setFillColor(INK)
    canvas.rect(0, 0, letter[0], letter[1], fill=1, stroke=0)
    canvas.setFillColor(CYAN)
    canvas.rect(0, letter[1] - 0.14 * inch, letter[0], 0.14 * inch, fill=1, stroke=0)
    canvas.setStrokeColor(LINE)
    canvas.line(0.58 * inch, 0.48 * inch, letter[0] - 0.58 * inch, 0.48 * inch)
    canvas.setFont(FONT, 7.5)
    canvas.setFillColor(MUTED)
    canvas.drawString(0.58 * inch, 0.27 * inch, "TEMPEST MAINFRAME  •  TWITCH REVIEW WALKTHROUGH  •  v0.2.2")
    canvas.drawRightString(letter[0] - 0.58 * inch, 0.27 * inch, f"PAGE {doc.page}")
    canvas.restoreState()


getSampleStyleSheet()
title = ParagraphStyle("Title", fontName=FONT_BOLD, fontSize=25, leading=29, textColor=TEXT, spaceAfter=10)
subtitle = ParagraphStyle("Subtitle", fontName=FONT, fontSize=11.2, leading=16, textColor=MUTED, spaceAfter=12)
eyebrow = ParagraphStyle("Eyebrow", fontName=FONT_BOLD, fontSize=7.5, leading=10, textColor=CYAN, tracking=1.6, spaceAfter=5)
heading = ParagraphStyle("Heading", fontName=FONT_BOLD, fontSize=16, leading=20, textColor=TEXT, spaceBefore=7, spaceAfter=7)
body = ParagraphStyle("Body", fontName=FONT, fontSize=9.2, leading=13.3, textColor=MUTED, spaceAfter=6)
step = ParagraphStyle("Step", fontName=FONT, fontSize=9.1, leading=13.2, textColor=TEXT, leftIndent=22, firstLineIndent=-22, spaceAfter=7)
small = ParagraphStyle("Small", fontName=FONT, fontSize=7.8, leading=11, textColor=MUTED)
small_bold = ParagraphStyle("SmallBold", fontName=FONT_BOLD, fontSize=8.1, leading=11, textColor=TEXT)


def p(text, style=body):
    return Paragraph(text, style)


def label(text):
    return p(text.upper(), eyebrow)


def callout(title_text, text, accent=CYAN):
    table = Table([[p(title_text, small_bold), p(text, small)]], colWidths=[1.42 * inch, 5.23 * inch])
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), SURFACE_2),
        ("BOX", (0, 0), (-1, -1), 0.8, accent),
        ("LINEBEFORE", (1, 0), (1, 0), 0.5, LINE),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 10),
        ("RIGHTPADDING", (0, 0), (-1, -1), 10),
        ("TOPPADDING", (0, 0), (-1, -1), 9),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 9),
    ]))
    return table


story = [
    Spacer(1, 0.23 * inch),
    label("Twitch Extension walkthrough  /  0.2.2"),
    p("Tempest Mainframe", title),
    p("Let a viewer trigger a free action from the Twitch video and see the result on stream.", subtitle),
    label("Broadcaster setup"),
    p("Connect the channel", heading),
]


def add_steps(instructions):
    for number, instruction in enumerate(instructions, 1):
        story.append(p(f"<font color='#54F2EB'><b>{number}.</b></font>&nbsp;&nbsp;{instruction}", step))


add_steps([
    "In the Twitch Creator Dashboard, activate Mainframe as a <b>Video Overlay</b> or <b>Video Component</b> on the test channel.",
    "Open the extension configuration. Choose the deck position, starting view and whether to show the action count. Select <b>Save Twitch Preferences</b>.",
    "In Studio 1.8.1, open <b>Twitch + Mainframe</b>, connect the same Twitch channel and pair it with <b>Tempest Signal</b>. Select and save at least one enabled visual interaction that a test viewer can use.",
    "Keep Studio running with viewer effects armed. Add its <b>Unified Stage</b> browser source to the active broadcast scene and make it visible.",
])
story += [
    callout("STUDIO DOWNLOAD", "<link href='https://github.com/xSTORMYxSHM/Tempest-Streaming-Studio/releases/tag/v1.8.1' color='#54F2EB'>Download Tempest Streaming Studio 1.8.1 from GitHub</link>"),
    Spacer(1, 0.23 * inch), label("Viewer walkthrough"), p("Trigger an action", heading),
]
add_steps([
    "Open the live channel as a signed-in Twitch viewer. For the overlay, select the lightning tab on the video. For the component, open Mainframe from the player's extensions menu.",
    "Look for <b>Studio Online</b> and choose the enabled action. If a targeting grid opens, select the point on the video where the effect should appear.",
    "Check for the acceptance message in Mainframe. Watch the broadcast for the effect after the normal stream delay.",
])
story += [
    callout("IF THE DECK IS EMPTY", "Check that the channel is paired, Studio is online and an action is enabled and published to Mainframe. The same list appears in both player layouts.", GREEN),
    Spacer(1, 0.18 * inch), label("What changed in 0.2.2"),
    p("The overlay and compact component use one channel action list. Twitch saves display preferences. Studio manages actions, viewer permissions, placement and cooldowns."),
]

OUTPUT.parent.mkdir(parents=True, exist_ok=True)
doc = BaseDocTemplate(str(OUTPUT), pagesize=letter, leftMargin=0.58 * inch, rightMargin=0.58 * inch, topMargin=0.48 * inch, bottomMargin=0.62 * inch, title="Tempest Mainframe Extension Reviewer Walkthrough", author="Storm Horizon Media")
frame = Frame(doc.leftMargin, doc.bottomMargin, doc.width, doc.height, id="normal", leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
doc.addPageTemplates([PageTemplate(id="Tempest", frames=[frame], onPage=draw_page)])
doc.build(story)
print(OUTPUT)
