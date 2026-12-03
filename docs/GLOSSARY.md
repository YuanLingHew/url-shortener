# URL Shortener

Turns long Destinations into short, trackable addresses that can be printed as QR codes at physical places,
so traffic can later be traced back to where it came from.

## Links

**Link**:
The record created by one shorten request, tying one Key to one Destination. Shortening the same Destination twice
creates two Links.
_Avoid_: Short link (when you mean the record), mapping, entry

**Destination**:
The address a Link redirects visitors to, as submitted by the creator and normalised once at creation.
_Avoid_: Original URL, target, long URL. Exception: _target safety_ is the accepted name for the SSRF check
(private/internal address and own-host guard), as used in milestone M3 and `target-safety.e2e-spec.ts`.

**Key**:
The short identifier that names one Link.
_Avoid_: Code, slug, ID, hash

**Short URL**:
The public address of a Link: the service's base address plus the Link's Key. This is what goes into a QR code.
_Avoid_: Short link, alias

**Shorten**:
The act of creating a new Link for a Destination.
_Avoid_: Register, save

**Accessible**:
A Destination that, at the moment its Link is created, is publicly routable and responds with anything other than
"not found", "gone" or a server failure. It is checked once at creation and is never an ongoing property of a Link.
_Avoid_: Valid (that means well-formed only), reachable, live

## Tracking (next phase)

**Visit**:
One request for a Short URL that results in a redirect to its Destination.
_Avoid_: Click, scan, hit

**Unique Visitor**:
A distinct person counted once per Link, identified approximately and without storing who they are.
_Avoid_: Unique click, user

**Location**:
The physical place where a Link's QR code is displayed, such as one entrance of one mall.
_Avoid_: Place, site, venue

**Channel**:
The route by which visitors reach a Link, such as a QR code or an Instagram bio. A scan is a Visit whose Channel is QR.
_Avoid_: Source, medium, referrer
