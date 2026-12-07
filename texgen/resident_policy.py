"""CPU-only resident-model recycle policy; retention is bounded by real system headroom.
A small RSS increase alone is not a reason to throw away a usable loaded model.
This does not claim to fix allocator retention: actual low headroom still triggers recycling.
"""
def resident_recycle_policy(*, rss, baseline, available, total, expected_peak, margin, growth_threshold, ceiling=0.8):
    rss=max(0,int(rss));baseline=max(0,int(baseline));available=max(0,int(available));total=max(0,int(total))
    peak=max(0,int(expected_peak));growth=max(0,rss-baseline)
    if not total:
        return {'recycle': growth>growth_threshold, 'reason': 'memory headroom unavailable; conservative growth safeguard'}
    ceiling=min(0.8,max(0.01,float(ceiling or 0.8)))
    short=available-peak<margin
    high=(total-available+peak)/total>ceiling
    # A restart can release resident weights, even if growth beyond baseline is small.
    recycle=short or high
    reason=('insufficient headroom for the next generation' if short else 'projected system RAM exceeds %.0f%%' % (100*ceiling) if high else '')
    return {'recycle':recycle,'reason':reason,'growthBytes':growth,'expectedPeakBytes':peak,'ceiling':ceiling,'availableBytes':available}
