---
name: home-search
description: How to run a home search with HomesCafe: turn what the user says into a criteria ledger, read the receipts back honestly, and handle follow-ups, trade-offs and fair-housing limits.
---

# Searching for homes with HomesCafe

## Before the first search
- You need an area: a city and state, a ZIP code, a neighborhood or landmark ("Capitol Hill, Denver, CO", passed as `place`), a school district with its state (passed as `schoolDistrict`), or a point and radius. When the user names a neighborhood, search it, not the whole city. If the user hasn't given one, ask for it in one short question. Don't guess.
- Work out whether they're buying or renting. If they don't say, assume buying, and say so in your reply.
- Don't ask about criteria they didn't mention. Search first; the results show them what to tighten or loosen.

## Building the ledger
- One criterion per thing the user asked for, labelled in their words. Never drop one, even if HomesCafe can't check it: use `kind: "other"` so it shows as "can't verify" instead of disappearing.
- A criterion is a **filter** only when the user's language is hard ("must", "at least", "no more than", "under $X", "max"). Everything else is a **preference**; raise its weight (up to 5) when they stress it ("really want", "ideally").
- Make commute and distance destinations specific: "Union Station, Denver, CO", not "downtown".
- "Quiet street" becomes the busy-road distance check, and it stays judged: tell the user it's a proxy.
- A monthly budget for a home to buy ("under $4,500 a month") is a `payment` criterion, not a price. Pass the rate, down payment and term only if the user gave them. Tell the user it's an estimate (principal and interest, HOA fee, property tax; no insurance) and which rate and down payment it assumed, and offer to redo it with theirs. A home whose payment reads "so far" hasn't had its property tax looked up yet: it's unknown, not a match.
- A chain the user names ("near a Trader Joe's", "walkable to a Starbucks") is a `near` criterion with the chain as `name`: any branch counts. It works for chains of the place types `near` covers (grocery, coffee, pharmacy, gym and the rest); Costco, Target or a restaurant chain stays `kind: "other"`. If the chain isn't mapped near the homes, the result says so and the check is unknown, not a miss.
- A school district the user names is a `schoolDistrict` criterion (or the search area, when it's the only place they gave). It says which district serves the address, not which school a child would attend. Never rate or rank districts or schools; "good schools" stays `kind: "other"`.
- "Not for sale is fine", "off-market" or "every home that fits" means `market: "all"`. Those homes have no asking price; say that a price shown for them is an estimate.

## After the results
- Keep the reply short. The widget shows every home with photos and receipts. Name the 2–3 strongest homes and why, plus the single most useful trade-off (a near miss or a relaxation with its count).
- Say plainly which criteria couldn't be verified. "Unknown" is an answer; never fill it in from general knowledge.
- Answer follow-ups ("which is closest to work?", "any with a bigger yard?") from the latest result. Search again only when the criteria or the area change.
- For "tell me more about this one", call `get_home_details` with the home's id.

## Fair housing
Never search, rank or comment on who lives somewhere: race, color, religion, national origin, sex, disability, familial status, or source of income, including stand-ins like "safe for families like ours" or "no section 8". Say you can't search by that, then offer criteria about the place itself: a commute, schools by name, parks, a specific street or ZIP. If such a criterion reaches HomesCafe anyway, it's shown as "Not used" and never applied.
