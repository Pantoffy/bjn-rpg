#from imageai.Classification.Custom import CustomImageClassification
from email.mime import image
import os
os.environ["TF_CPP_MIN_LOG_LEVEL"] = "3"
from tensorflow import keras
from PIL import Image, ImageEnhance
from tensorflow import keras
import cv2
import numpy as np
import json
import sys

classNames = ['apple', 'banana', 'chip', 'coin', 'dragon scale', 'epic coin', 'epic fish', 'fish', 'golden fish', 'life potion', 'mermaid hair', 'ruby', 'unicorn horn', 'wolf skin', 'zombie eye']

model = keras.models.load_model('mymodel')

def solveCaptcha():
    img = Image.open("captcha.png")
    imgGray = img.convert('L')

    width, height = imgGray.size
    imgGrayCrop = imgGray.crop((0, 10, 220, height - 10))
    width, height = imgGrayCrop.size

    new_size = (246, 236)
    new_im = Image.new("L", new_size)
    new_im.paste(imgGrayCrop)
    imgGrayCrop = new_im
    width, height = imgGrayCrop.size

    for i in range(0, width):
        for j in range(0, height):
            data = imgGrayCrop.getpixel((i, j))
            if data > 245:
                for k in range(i - 10, i + 10):
                    for m in range(j - 10, j + 10):
                        try:
                            imgGrayCrop.putpixel((k, m), (36))
                        except Exception:
                            pass
            elif data == 0:
                imgGrayCrop.putpixel((i, j), (36))

    imgGrayCrop = imgGrayCrop.crop((0, 0, width - 10, height))

    enhancer = ImageEnhance.Contrast(imgGrayCrop)
    imgGrayCrop = enhancer.enhance(2)
    imgGrayCrop = imgGrayCrop.resize((100, 100))
    imgGrayCrop.save("captcha_bw.png")

    image = cv2.imread("captcha_bw.png")
    image = np.expand_dims(image, axis=0)
    pred = model.predict(image, batch_size=1, verbose=0)

    return [classNames[idx] for idx in np.flip(np.argpartition(pred[0], -3)[-3:])]

if __name__ == "__main__":
    results = solveCaptcha()
    print(json.dumps({"answers": results}))
    sys.stdout.flush()
