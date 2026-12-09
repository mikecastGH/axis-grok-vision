if ([(.classes // [])[] | select(.type != "LicensePlate" and .type != "Head" and .type != "Face")] | length) == 0 then null else
{ id, channel_id, start_time, end_time, duration, minimum_speed, maximum_speed,
  classes: [ (.classes // [])[] | select(.type != "LicensePlate" and .type != "Head" and .type != "Face")
    | {type, score, colors, upper_clothing_colors, lower_clothing_colors, carries_bag}
    | with_entries(select(.value != null)) ],
  path_count: ((.path // []) | length),
  path: ((.path // []) as $p | ($p | length) as $n
    | if $n <= 8 then $p else [range(0; 8) as $i | $p[($i * ($n - 1) / 7) | floor]] end) }
end
