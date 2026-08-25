# Constant Scroll Page Recorder Chrome extension

This extension opens its controls in a separate popup window when the toolbar icon is clicked. The popup can be dragged outside Chrome or onto another monitor, keeping the page being recorded unobstructed.

## Install locally

1. Open `chrome://extensions` in Chrome.
2. Turn on **Developer mode**.
3. Choose **Load unpacked** and select this folder.
4. Open the page you want to record and click the extension icon.
5. Edit **Target URL** if you want to use a page other than the detected tab.
6. Set the speed in pixels per second.
7. Optionally use **Find navbar pages** to add same-site links from the target page’s main navigation, or add page URLs manually.
8. Click **Record page/pages** for the automatic recording workflow, or use **Start** for manual scrolling only.

Additional pages are kept only while the detached control window remains open. Closing and reopening it starts with an empty list. **Clear** removes every additional page immediately.

If the edited target URL differs from the tab that was detected when the controls opened, the extension opens the target in a new tab before manual scrolling, navbar extraction, or recording begins. Chrome requires one extension-icon click on a newly opened tab before that tab can be captured; after this click, a pending recording starts automatically.

## Automatic recording sequence

1. The selected page is prepared for tab capture and reloaded.
2. Recording starts after the reload finishes.
3. The extension records a 1.5-second lead-in.
4. It scrolls from the top at the selected pixels-per-second speed.
5. At the bottom it waits 1.5 seconds, opens the next queued URL in the same captured tab, and repeats the scroll.
6. At the bottom of the final page it records a 1.5-second tail, stops, and downloads one timestamped `.webm` video containing the complete sequence.

Only the webpage tab is captured, so the separate control window is not visible in the recording. The page scrollbar is hidden before recording begins, kept hidden across queued page loads, and restored after the recorder stops. Recordings are video-only and stay entirely on your computer.

Navbar extraction scans semantic and commonly named navigation containers, keeps only same-site `http://` or `https://` links, removes duplicates and in-page anchors, and preserves navbar order. Menus built entirely from JavaScript buttons without normal links still need to be added manually.

The manual mode includes Pause, Resume, and Stop controls. Chrome-protected pages such as `chrome://` pages cannot be controlled or recorded by extensions. Chrome 116 or newer is required.

Version 1.1.1 preserves exact elapsed time and fractional pixel movement, so the selected speed remains accurate even at low frame rates or slow scroll settings. Manual scroll speed can also be adjusted while scrolling.

Version 1.1.2 raises the maximum selectable scroll speed to 1,000 pixels per second.

Version 1.1.3 temporarily disables a page's smooth-scroll easing and scroll snapping while Constant Scroll is active, then restores the page's original styles. This prevents websites from slowing down repeated extension scroll commands.

Version 1.2.0 adds an ordered multi-page recording queue. Additional URLs open in the same captured tab after each page reaches the bottom, and recording stops only after the final page.

Version 1.3.0 hides the webpage scrollbar for the complete recording and adds automatic same-site page extraction from the current page’s navbar.

Version 1.4.0 introduces a cleaner light interface, an editable target URL with automatic new-tab handling, a session-only page list, and a Clear button for all additional pages.

Version 1.5.0 restyles the detached controls with a dark navy, violet, and cyan visual system and adds a custom Constant Scroll icon for Chrome's extension toolbar and the control window.

Version 1.5.1 renames the extension to Constant Scroll Page Recorder for Chrome Web Store publishing.
