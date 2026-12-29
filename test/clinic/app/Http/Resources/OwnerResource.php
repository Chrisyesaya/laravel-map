<?php
namespace App\Http\Resources;

use Illuminate\Http\Resources\Json\JsonResource;

class OwnerResource extends JsonResource
{
    public function toArray($request): array
    {
        return [
            'id' => $this->id,
            $this->mergeWhen($request->boolean('contact'), ['email' => $this->email, 'phone' => $this->phone]),
            'pets' => $this->whenCounted('pets'),
            'branch' => $this->whenLoaded('branch', fn () => $this->branch->name),
        ];
    }
}
