"""Libraries to pre-crawl with `cli.py seed`: Washington's public OverDrive libraries (keys checked against the live API, Nov 2026).

Most small Washington libraries (Whatcom, Bellingham, Walla Walla, Port Townsend, Camas, Anacortes, the San Juans, ...) are not
separate OverDrive libraries: they lend through the Washington Anytime Library consortium, which the `anytime-puyallup` entry covers
(`anytime` is the same collection). Find others with `cli.py find "name"`. The index holds at most 52 libraries.
"""

WASHINGTON = [   # (OverDrive key, display name)
    ("kcls", "King County Library System"),
    ("spl", "Seattle Public Library"),
    ("piercecounty", "Pierce County Library System"),
    ("tacoma", "Tacoma Public Library"),
    ("anytime-puyallup", "Washington Anytime Library"),
    ("sno-isle", "Sno-Isle Libraries"),
    ("scld", "Spokane County Library District"),
    ("spokanelibrary", "Spokane Public Library"),
    ("fortvancouver", "Fort Vancouver Regional Libraries"),
    ("timberland", "Timberland Regional Library"),
    ("krl", "Kitsap Regional Library"),
    ("everett", "Everett Public Library"),
    ("midcolumbialibraries", "Mid-Columbia Libraries"),
    ("ncwlibraries", "NCW Libraries"),
    ("yvl", "Yakima Valley Libraries"),
]
