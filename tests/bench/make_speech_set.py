"""36 distinct spoken lines (espeak-ng, three voices, varied speed) with their text, for speech-recognition
benchmarks: speech_set/line_NN.wav (16 kHz mono) and speech_set/truth.json."""
import json, os, subprocess, sys

LINES = [
    "We can still change everything if we leave tonight.", "Wait for me at the old bridge.", "Nobody told me the train was cancelled.",
    "Put the box on the table and step back.", "I have never seen a storm like this before.", "Where did you hide the keys?",
    "The captain wants to see you in his office.", "Close the door, it is getting cold.", "Listen carefully, I will say it only once.",
    "My brother lives in a small village by the sea.", "We need more water before the sun goes down.", "That is not what I asked you to do.",
    "Turn left after the church and keep going.", "She found the letter under the floor.", "Help me lift this, it is too heavy.",
    "The market opens at seven in the morning.", "Do you remember the night we met?", "Everyone is waiting for your answer.",
    "I will call you as soon as I arrive.", "The engine stopped in the middle of the road.", "Give me five minutes to get ready.",
    "This map is older than the city itself.", "Why are you always late on Mondays?", "Keep your voice down, they can hear us.",
    "The last bus leaves at midnight.", "Tell her the truth, she deserves it.", "I think the bridge will not hold much longer.",
    "Bring the blue folder from my desk.", "We lost the signal near the mountains.", "Thank you for coming all this way.",
    "The garden looks beautiful in spring.", "Stay here until I come back for you.", "Someone has been reading my notes.",
    "Breakfast is ready, come downstairs.", "Follow the river and you will find the camp.", "Now everything depends on us.",
]
VOICES = [("en+m3", 165), ("en+f4", 175), ("en+m1", 150)]

def main(out):
    os.makedirs(out, exist_ok=True)
    truth = []
    for i, text in enumerate(LINES):
        v, speed = VOICES[i % 3]
        raw, wav = os.path.join(out, f"raw_{i:02d}.wav"), os.path.join(out, f"line_{i:02d}.wav")
        subprocess.run(["espeak-ng", "-v", v, "-s", str(speed + (i % 4) * 8), "-w", raw, text], check=True)
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", raw, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wav], check=True)
        os.remove(raw)
        truth.append({"file": os.path.basename(wav), "text": text})
    json.dump(truth, open(os.path.join(out, "truth.json"), "w"), indent=1)
    print(f"{len(truth)} lines in {out}")

if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "speech_set")
