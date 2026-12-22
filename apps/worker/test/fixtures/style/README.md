# Style fixtures (V1-24)

Nothing here comes from a reference video: the owner's references stay
outside Git.

- `ffprobe.json`, `scenes.txt`, `ebur128.txt`: the outputs of ffprobe, FFmpeg
  scene detection (`select=gt(scene\,0.08),metadata=print`) and EBU R128 on a
  synthetic 6.5 s video made of three flat shots (2 s, 3 s, 1.5 s, different
  brightness) and a tone:

  ```sh
  ffmpeg -f lavfi -i "color=c=0x202040:s=720x1280:r=30:d=2" \
    -f lavfi -i "color=c=0x808080:s=720x1280:r=30:d=3" \
    -f lavfi -i "color=c=0xf0f0f0:s=720x1280:r=30:d=1.5" \
    -f lavfi -i "sine=f=330:d=6.5" \
    -filter_complex "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]" \
    -map "[v]" -map 3:a -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest synthetic.mp4
  ```

- `whisper-fr.json`: a hand-written whisper.cpp `-oj` file (French, with a
  sound tag).
- `answer.json`: a hand-written agent answer of 16 rules, one of them with no
  number.
