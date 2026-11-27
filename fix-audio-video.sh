find ./media/videos -type f \( -iname "*.mp4" -o -iname "*.mkv" -o -iname "*.mov" -o -iname "*.m4v" -o -iname "*.avi" \) | while IFS= read -r file; do
  audio_codec=$(ffprobe -v error -select_streams a:0 -show_entries stream=codec_name -of default=noprint_wrappers=1:nokey=1 "$file")
  video_codec=$(ffprobe -v error -select_streams v:0 -show_entries stream=codec_name -of default=noprint_wrappers=1:nokey=1 "$file")

  if [[ "$audio_codec" == "aac" || "$audio_codec" == "mp3" ]] && [[ "${file##*.}" == "mp4" || "${file##*.}" == "MP4" ]]; then
    echo "OK (already MP4 + $audio_codec): $file"
    continue
  fi

  dir=$(dirname "$file")
  base=$(basename "${file%.*}")
  tmp_out="${dir}/${base}.converting.mp4"
  final_out="${dir}/${base}.mp4"

  echo "Converting ($video_codec / $audio_codec -> AAC stereo MP4): $file"
  if ffmpeg -nostdin -y -i "$file" -map 0:v:0 -map 0:a:0? -c:v copy -c:a aac -ac 2 -b:a 192k -movflags +faststart "$tmp_out"; then
    rm -f "$file"
    mv "$tmp_out" "$final_out"
    echo "Done: $final_out"
  else
    rm -f "$tmp_out"
    echo "FAILED (original kept): $file"
  fi
done

