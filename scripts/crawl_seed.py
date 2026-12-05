"""Per-notice idempotent seed replacement; failed notices never touch existing data."""
from datetime import datetime
from zoneinfo import ZoneInfo

def replace_notice(existing, replacement, url, number_floor=0):
    if any(row['处罚书url']!=url for row in replacement):raise ValueError('Replacement contains another notice')
    keys=[row['source_key'] for row in replacement]
    if len(keys)!=len(set(keys)):raise ValueError('Duplicate keys inside notice')
    old={row['source_key']:row for row in existing}
    others=[dict(row) for row in existing if row['处罚书url']!=url]
    if set(keys)&{row['source_key'] for row in others}:raise ValueError('Key collides with another notice')
    number=max([number_floor]+[int(row['seed_row_number']) for row in existing])
    clock=datetime.now(ZoneInfo('Asia/Shanghai')).isoformat(timespec='seconds')
    for source in replacement:
        row=dict(source);previous=old.get(row['source_key'])
        if previous:
            row['seed_row_number']=previous['seed_row_number']
            unchanged=all(previous.get(k,'')==row.get(k,'') for k in row if k not in ('seed_row_number','update_time'))
            row['update_time']=previous['update_time'] if unchanged else clock
        else:
            number+=1;row['seed_row_number']=str(number);row['update_time']=clock
        others.append(row)
    return sorted(others,key=lambda row:(row['发布时间'],row['处罚书url'],row['source_key']),reverse=True)
