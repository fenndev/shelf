"""Libraries to pre-crawl. `cli.py seed` adds each one (resolving the name via the Libby directory, verified live) and crawls it.

Exact OverDrive keys are given where known. The others are names that `seed` resolves to the best verified match, so
check the output of `cli.py seed --dry-run` once. Many small Washington libraries share the Washington Anytime Library
consortium collection, so that one entry covers them. The index holds at most 52 libraries (one bit each in lib_mask).
"""

WASHINGTON = [
    # (OverDrive key or None, name used to look it up)
    ("kcls", "King County Library System"),
    ("spl", "Seattle Public Library"),
    ("pcls", "Pierce County Library System"),
    ("tpl", "Tacoma Public Library"),
    ("anytime-puyallup", "Washington Anytime Library"),
    (None, "Sno-Isle Libraries"),
    (None, "Spokane County Library District"),
    (None, "Spokane Public Library"),
    (None, "Fort Vancouver Regional Library District"),
    (None, "Timberland Regional Library"),
    (None, "Kitsap Regional Library"),
    (None, "Whatcom County Library System"),
    (None, "Bellingham Public Library"),
    (None, "Everett Public Library"),
    (None, "Mid-Columbia Libraries"),
    (None, "North Central Washington Libraries"),
    (None, "Yakima Valley Libraries"),
    (None, "Walla Walla Public Library"),
    (None, "Jefferson County Library"),
    (None, "Port Townsend Public Library"),
    (None, "Richland Public Library"),
    (None, "Longview Public Library"),
    (None, "Neill Public Library"),
    (None, "Whitman County Library"),
    (None, "Kittitas County Libraries"),
    (None, "Skagit Valley Libraries"),
    (None, "San Juan Island Library"),
    (None, "Orcas Island Public Library"),
    (None, "Sedro-Woolley Public Library"),
    (None, "Anacortes Public Library"),
    (None, "Camas Public Library"),
    (None, "Washington State Library"),
]
