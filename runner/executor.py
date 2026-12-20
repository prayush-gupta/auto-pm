"""Report QA executor inventory without starting a container or accepting work."""
import argparse
import json
import os
from .execution_profiles import PROFILES
from .sandbox import require_test_image, MissingImage, ExecutionError


def status(image=None):
    image = os.getenv('AUTO_PM_TEST_IMAGE') if image is None else image
    try:
        require_test_image(image)
    except MissingImage:
        return {'available':False, 'code':'qa_image_missing', 'detail':'Install the selected profile’s digest-pinned image. Legacy Python jobs may need AUTO_PM_TEST_IMAGE.'}
    except ExecutionError:
        return {'available':False, 'code':'qa_executor_unavailable', 'detail':'Docker executable, daemon access or image inventory is unavailable.'}
    return {'available':True, 'code':'qa_image_installed', 'image':image,
            'qualification':'Image inventory only; actual sandbox execution must still be verified.'}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--profile', choices=PROFILES, help='Inspect the shared image for this profile')
    args = parser.parse_args()
    print(json.dumps(status(PROFILES[args.profile].image if args.profile else None)))
